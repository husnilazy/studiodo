using System.Collections.Concurrent;
using System.Globalization;

namespace StudiodoCanonBridge;

/// <summary>Backend yang mau mengalah kalau mesin lain sudah memegang kamera (diisi oleh CameraHub).</summary>
public interface IYieldingBackend
{
    Func<bool>? OtherConnected { get; set; }
}

// Mesin Sony via PTP langsung (WIA Escape), untuk kamera yang TIDAK ada di daftar Camera Remote SDK
// (mis. a6600). Protokol dan kode properti dari contoh "Camera Remote Command" Sony (PTP v2).
// Satu thread STA memegang semua COM/WIA; pekerjaan diantre lewat Run<T>() seperti mesin lain.
public sealed class SonyPtpCamera : ICameraBackend, IYieldingBackend, IRawCapture, ITetherCapture
{
    // Mode tether: aktif selama /tether/next ditanya paling lambat tiap TetherLapse.
    private const int TetherLapse = 10_000;
    private readonly object _tetherLock = new();
    private readonly List<(byte[] bytes, string name, long at)> _tethered = new();
    private long _tetherPolled = long.MinValue / 2;
    private string _tetherSession = "";
    private volatile bool _tetherFlush;
    private (string stem, string ext, long at) _lastShot;

    private readonly BlockingCollection<Action> _queue = new();
    private readonly Thread _thread;
    private readonly SonyPtpLink _link = new();
    private volatile bool _stop;
    private volatile bool _connected;
    private bool _everConnected;
    private string _name = "";
    private DateTime _nextTry = DateTime.MinValue;
    private int _fails;
    private Dictionary<ushort, PtpProp> _props = new();
    private readonly Dictionary<string, int> _rejectCount = new();
    private readonly Dictionary<ushort, int> _stepSign = new();
    private readonly Dictionary<string, Dictionary<string, ulong>> _maps = new();

    private volatile bool _liveWanted;
    private byte[]? _liveFrame;
    private long _liveLastRequest;

    public Func<bool>? OtherConnected { get; set; }
    public string Engine => "sony-ptp";
    public bool Connected => _connected;
    public string CameraName => _name;
    public string? LastError { get; private set; }
    public string State => _connected ? "ready" : _everConnected ? "asleep" : "none";

    public SonyPtpCamera()
    {
        if (string.Equals(Environment.GetEnvironmentVariable("SONY_PTP_ENABLED"), "false", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Sony PTP dimatikan (SONY_PTP_ENABLED=false)");
        if (Type.GetTypeFromProgID("WIA.DeviceManager") == null)
            throw new InvalidOperationException("Windows Image Acquisition (WIA) tidak tersedia");
        _thread = new Thread(Loop) { IsBackground = true, Name = "sony-ptp" };
        _thread.SetApartmentState(ApartmentState.STA);
        _thread.Start();
    }

    public Task<T> Run<T>(Func<T> work)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        _queue.Add(() =>
        {
            try { tcs.SetResult(work()); }
            catch (Exception ex) { tcs.SetException(ex); }
        });
        return tcs.Task;
    }

    private void Loop()
    {
        try
        {
            long lastGrab = 0, lastBeat = Environment.TickCount64, lastTether = 0;
            while (!_stop)
            {
                if (_queue.TryTake(out var job, 10)) { job(); continue; }
                var now = Environment.TickCount64;

                if (!_connected)
                {
                    if (DateTime.UtcNow >= _nextTry) { TryConnect(); _nextTry = DateTime.UtcNow.AddSeconds(3); }
                    continue;
                }

                if (_liveWanted)
                {
                    if (now - _liveLastRequest > EdsCamera.LiveIdleStop.TotalMilliseconds) { _liveWanted = false; _liveFrame = null; }
                    else if (now - lastGrab >= 50) { lastGrab = now; GrabLiveFrame(); }
                }

                if (TetherActive && now - lastTether >= 400) { lastTether = now; PollTether(); }

                // Detak: sekaligus mendeteksi kamera yang dicabut/mati. Saat live view, frame sudah jadi tanda hidup.
                if (now - lastBeat >= (_liveWanted ? 5000 : 2500)) { lastBeat = now; Refresh(); }
            }
            _link.Close();
        }
        catch (Exception ex)
        {
            LastError = ex.Message;
            Console.WriteLine($"[canon-bridge] mesin Sony PTP berhenti: {ex.Message}");
        }
    }

    public void Dispose()
    {
        _stop = true;
        _thread.Join(3000);
    }

    // ---- koneksi -----------------------------------------------------------------------------

    private void Drop(string why)
    {
        Console.WriteLine($"[canon-bridge] kamera Sony (PTP) terputus: {why}");
        _link.Close();
        _connected = false;
        _liveWanted = false;
        _liveFrame = null;
        _fails = 0;
    }

    private void TryConnect()
    {
        if (OtherConnected?.Invoke() == true) return; // mesin lain sudah memegang kamera

        List<string> ids;
        try { ids = SonyPtpLink.EnumerateDeviceIds(); }
        catch (Exception ex) { LastError = $"WIA tidak bisa dibaca: {ex.Message}"; return; }

        foreach (var id in _rejectCount.Keys.Where(k => !ids.Contains(k)).ToList()) _rejectCount.Remove(id);
        foreach (var id in ids)
        {
            if (_rejectCount.GetValueOrDefault(id) >= 5) continue; // bukan kamera Sony / tidak bisa PTP
            if (!_link.Open(id)) { Reject(id); continue; }
            var info = _link.GetDeviceInfo();
            if (info == null) { _link.Close(); Reject(id); continue; }
            if (!info.Manufacturer.Contains("Sony", StringComparison.OrdinalIgnoreCase)) { _link.Close(); _rejectCount[id] = 99; continue; }
            if (!info.Operations.Contains(SonyPtpLink.OpConnect))
            {
                _link.Close();
                LastError = $"{info.Model} terdeteksi tapi USB Connection bukan \"PC Remote\" — ubah di menu kamera lalu colok ulang kabel";
                continue;
            }
            var err = _link.SdioHandshake();
            if (err != null) { _link.Close(); LastError = $"{info.Model}: {err}"; continue; }
            Thread.Sleep(200);
            var props = _link.GetAllProps();
            if (props == null) { _link.Close(); LastError = $"{info.Model}: properti kamera tidak terbaca"; continue; }

            _props = props;
            _name = info.Model;
            _connected = true;
            _everConnected = true;
            _fails = 0;
            LastError = null;
            Console.WriteLine($"[canon-bridge] kamera Sony terhubung lewat PTP: {_name} ({props.Count} properti)");
            return;
        }
    }

    // Gagal dibuka bukan selalu salah perangkat (kamera baru dicolok, WIA baru dimulai ulang): catat alasannya.
    private void Reject(string id)
    {
        _rejectCount[id] = _rejectCount.GetValueOrDefault(id) + 1;
        LastError = $"Kamera di USB belum bisa dibuka ({_link.LastFailure})";
        Console.WriteLine($"[canon-bridge] Sony PTP gagal membuka perangkat (percobaan {_rejectCount[id]}): {_link.LastFailure}");
    }

    private Dictionary<ushort, PtpProp>? Refresh()
    {
        var p = _link.GetAllProps();
        if (p == null)
        {
            if (++_fails >= 3) Drop("tidak merespons");
            return null;
        }
        _fails = 0;
        _props = p;
        return p;
    }

    private void RequireConnected()
    {
        if (!_connected) throw new InvalidOperationException("Kamera tidak terhubung");
    }

    // ---- tether (tombol kamera / remote) ------------------------------------------------------

    private bool TetherActive => Environment.TickCount64 - Interlocked.Read(ref _tetherPolled) < TetherLapse;

    public byte[]? NextTethered(string session)
    {
        var now = Environment.TickCount64;
        var previous = Interlocked.Exchange(ref _tetherPolled, now);
        lock (_tetherLock)
        {
            // Sesi baru, atau lama tidak ditanya: foto yang tertahan bisa milik pelanggan sebelumnya.
            if (now - previous >= TetherLapse || session != _tetherSession)
            {
                _tetherSession = session;
                _tethered.Clear();
                _tetherFlush = true;
                return null;
            }
            // Tunggu sebentar: pasangan RAW dari jepretan RAW+JPEG bisa menyusul.
            if (_tethered.Count == 0 || now - _tethered[0].at < 700) return null;
            var first = _tethered[0].bytes;
            _tethered.RemoveAt(0);
            return first;
        }
    }

    private void Keep(byte[] bytes, string name)
    {
        var now = Environment.TickCount64;
        var stem = Path.GetFileNameWithoutExtension(name);
        var ext = Path.GetExtension(name).ToLowerInvariant();
        lock (_tetherLock)
        {
            // RAW+JPEG menghasilkan dua file per jepretan: simpan RAW-nya saja.
            if (stem == _lastShot.stem && ext != _lastShot.ext && now - _lastShot.at < 4000)
            {
                if (ext == ".arw" && _tethered.Count > 0) _tethered[^1] = (bytes, name, now);
                if (ext == ".arw") _lastShot = (stem, ext, now);
                return;
            }
            _lastShot = (stem, ext, now);
            _tethered.Add((bytes, name, now));
            if (_tethered.Count > 40) _tethered.RemoveAt(0);
        }
    }

    /// <summary>Satu foto dari antrean kamera, atau null bila kosong. Objek hanya ditanyakan saat flag 0x8000 menyala.</summary>
    private (byte[] bytes, string name)? Grab(Dictionary<ushort, PtpProp>? props)
    {
        if (props == null || !props.TryGetValue(ShootFileInfo, out var flag) || (flag.Current & 0x8000) == 0) return null;
        var info = _link.GetObjectInfo(SonyPtpLink.ShotObject);
        if (info == null) return null;
        var data = _link.GetObject(SonyPtpLink.ShotObject, (int)info.Value.size);
        if (data == null || data.Length < info.Value.size) return null;
        return (data.AsSpan(0, (int)info.Value.size).ToArray(), info.Value.name);
    }

    private void PollTether()
    {
        var props = Refresh();
        if (_tetherFlush)
        {
            var dropped = 0;
            while (dropped < 30 && Grab(props) != null) { dropped++; Thread.Sleep(120); props = Refresh(); }
            if (dropped > 0) Console.WriteLine($"[canon-bridge] {dropped} foto lama dibuang saat tether mulai");
            _tetherFlush = false;
            return;
        }
        if (Grab(props) is { } shot)
        {
            Keep(shot.bytes, shot.name);
            Console.WriteLine($"[canon-bridge] jepretan dari kamera diambil: {shot.name} ({shot.bytes.Length / 1024} KB)");
        }
    }

    // ---- foto --------------------------------------------------------------------------------

    private const ushort S1 = 0xD2C1, S2 = 0xD2C2, ShootFileInfo = 0xD215, FocusModeCode = 0x500A;
    private const ushort Up = 0x0001, Down = 0x0002;

    private void Button(ushort code, ushort state, string what)
    {
        var r = _link.ControlDevice(code, state);
        if (!r.Ok) throw new InvalidOperationException($"Kamera menolak perintah {what} ({r.Describe()})");
    }

    public Task<byte[]> CaptureAsync(TimeSpan timeout) => CaptureAsync(timeout, false);

    public async Task<byte[]> CaptureAsync(TimeSpan timeout, bool raw)
    {
        var afMs = int.TryParse(Environment.GetEnvironmentVariable("SONY_AF_MS"), out var v) ? v : 500;
        var files = await Run(() =>
        {
            var first = CaptureNow(timeout, afMs);
            var all = new List<(byte[] bytes, string name)> { first };
            all.AddRange(DrainRest());
            return all;
        });
        static bool IsRaw(string name) => Path.GetExtension(name).Equals(".arw", StringComparison.OrdinalIgnoreCase);
        static bool IsJpeg(string name) => Path.GetExtension(name).ToLowerInvariant() is ".jpg" or ".jpeg" or "";
        if (raw)
        {
            var found = files.FirstOrDefault(f => IsRaw(f.name));
            if (found.bytes != null) return found.bytes;
        }
        var jpeg = files.FirstOrDefault(f => IsJpeg(f.name));
        if (jpeg.bytes != null) return jpeg.bytes;
        throw new InvalidOperationException($"Kamera menyimpan {Path.GetExtension(files[0].name)} — ubah kualitas gambar ke JPEG di menu kamera");
    }

    // RAW+JPEG menghasilkan dua file per jepretan. Sisanya harus diambil juga, kalau tidak jepretan berikutnya kacau.
    // Objek hanya ditanyakan selama flag 0x8000 menyala (lihat catatan di CaptureNow).
    private List<(byte[] bytes, string name)> DrainRest()
    {
        var rest = new List<(byte[] bytes, string name)>();
        var deadline = Environment.TickCount64 + 1500;
        while (rest.Count < 3 && Environment.TickCount64 < deadline)
        {
            Thread.Sleep(120);
            var p = Refresh();
            if (p == null) break;
            if (!p.TryGetValue(ShootFileInfo, out var sf) || (sf.Current & 0x8000) == 0) continue;
            var info = _link.GetObjectInfo(SonyPtpLink.ShotObject);
            if (info == null) break;
            var data = _link.GetObject(SonyPtpLink.ShotObject, (int)info.Value.size);
            if (data == null || data.Length < info.Value.size) break;
            rest.Add((data.AsSpan(0, (int)info.Value.size).ToArray(), info.Value.name));
            deadline = Environment.TickCount64 + 1500;
        }
        return rest;
    }

    private (byte[] bytes, string name) CaptureNow(TimeSpan timeout, int afMs)
    {
        RequireConnected();
        var props = Refresh() ?? throw new InvalidOperationException("Kamera tidak merespons");
        var manual = props.TryGetValue(FocusModeCode, out var fm) && fm.Current == 1;
        var useAf = !manual && afMs > 0;
        // Jepretan yang tidak pernah diambil PC (mis. dari tombol kamera/remote) tertahan di antrean kamera dan akan
        // terus menutupi foto baru. Kosongkan dulu. Objek foto HANYA boleh ditanyakan saat flag 0x8000 di D215 menyala:
        // tanpa itu kamera menolak dan seluruh sesi PTP rusak sampai disambung ulang.
        var stale = 0;
        if (TetherActive && !_tetherFlush)
            for (var n = 0; n < 30 && Grab(props) is { } waiting; n++) { Keep(waiting.bytes, waiting.name); Thread.Sleep(120); props = Refresh(); }
        while (stale < 30 && props != null && props.TryGetValue(ShootFileInfo, out var sf0) && (sf0.Current & 0x8000) != 0)
        {
            var old = _link.GetObjectInfo(SonyPtpLink.ShotObject);
            if (old == null || _link.GetObject(SonyPtpLink.ShotObject, (int)old.Value.size) == null) break;
            stale++;
            Thread.Sleep(120);
            props = Refresh();
        }
        if (stale > 0) Console.WriteLine($"[canon-bridge] {stale} foto lama di antrean kamera dibuang sebelum memotret");

        var s1Down = false;
        try
        {
            if (useAf) { Button(S1, Down, "fokus"); s1Down = true; Thread.Sleep(afMs); }
            Button(S2, Down, "foto");
            Thread.Sleep(200);
            Button(S2, Up, "foto");
        }
        finally
        {
            if (s1Down) _link.ControlDevice(S1, Up);
        }

        var deadline = Environment.TickCount64 + (long)timeout.TotalMilliseconds;
        while (Environment.TickCount64 < deadline)
        {
            Thread.Sleep(120);
            var p = Refresh();
            if (p == null) { if (!_connected) throw new InvalidOperationException("Kamera terputus saat memotret"); continue; }
            if (!p.TryGetValue(ShootFileInfo, out var sf) || (sf.Current & 0x8000) == 0) continue;

            var info = _link.GetObjectInfo(SonyPtpLink.ShotObject);
            if (info == null) continue;
            var data = _link.GetObject(SonyPtpLink.ShotObject, (int)info.Value.size);
            if (data == null || data.Length < info.Value.size) throw new IOException("Foto dari kamera tidak terunduh penuh");
            return (data.AsSpan(0, (int)info.Value.size).ToArray(), info.Value.name);
        }
        throw new TimeoutException("Timeout menunggu foto dari kamera");
    }

    public Task<bool> FocusAsync() => Run(() =>
    {
        RequireConnected();
        Button(S1, Down, "fokus");
        Thread.Sleep(700);
        var r = _link.ControlDevice(S1, Up);
        return r.Ok;
    });

    public Task<bool> DriveFocusAsync(bool far, int step) =>
        throw new NotSupportedException("Fokus manual dari layar belum tersedia untuk kamera Sony - gunakan ring fokus lensa");

    // ---- live view ---------------------------------------------------------------------------

    private void GrabLiveFrame()
    {
        var r = _link.Tx(SonyPtpLink.OpGetObject, new[] { SonyPtpLink.LiveObject }, false, null, 2 * 1024 * 1024);
        if (!r.Ok)
        {
            if (r.Hr != 0 && ++_fails >= 20) Drop("live view tidak merespons");
            return;
        }
        _fails = 0;
        var d = r.Data;
        if (d.Length < 12) return;
        // Objek live view: [offset u32][size u32] di depan, JPEG di d[offset .. offset+size].
        var off = BitConverter.ToUInt32(d, 0);
        var size = BitConverter.ToUInt32(d, 4);
        if (size < 4 || off + size > d.Length || d[off] != 0xFF || d[off + 1] != 0xD8) return;
        _liveFrame = d.AsSpan((int)off, (int)size).ToArray();
    }

    public async Task<bool> StartLiveAsync(TimeSpan wait)
    {
        await Run(() =>
        {
            RequireConnected();
            _liveLastRequest = Environment.TickCount64;
            if (!_liveWanted) { _liveFrame = null; _liveWanted = true; }
            return 0;
        });
        var deadline = Environment.TickCount64 + (long)wait.TotalMilliseconds;
        while (Environment.TickCount64 < deadline)
        {
            if (_liveFrame != null) return true;
            await Task.Delay(60);
        }
        return false;
    }

    public Task StopLiveAsync() => Run(() => { _liveWanted = false; _liveFrame = null; return 0; });
    public Task<bool> PrepareAsync(TimeSpan hold) => StartLiveAsync(TimeSpan.FromSeconds(8));
    public Task StandbyAsync() => StopLiveAsync();

    public byte[]? LatestLiveFrame()
    {
        _liveLastRequest = Environment.TickCount64;
        return _liveFrame;
    }

    // ---- properti ----------------------------------------------------------------------------

    private enum Mode { ReadOnly, Set, Step }
    private sealed record Def(string Name, string Label, string Group, ushort Code, Mode Mode);

    private static readonly Def[] Defs =
    {
        new("iso", "ISO", "exposure", 0xD21E, Mode.Step),
        new("shutterspeed", "Shutter Speed", "exposure", 0xD20D, Mode.Step),
        new("aperture", "Aperture", "exposure", 0x5007, Mode.Step),
        new("exposurecomp", "Kompensasi Eksposur (EV)", "exposure", 0x5010, Mode.Step),
        new("exposuremode", "Mode Eksposur (dial kamera)", "exposure", 0x500E, Mode.ReadOnly),
        new("meteringmode", "Metering", "exposure", 0x500B, Mode.ReadOnly),
        new("afmode", "Mode Fokus", "focus", FocusModeCode, Mode.Set),
        new("focusarea", "Area Fokus", "focus", 0xD22C, Mode.Set),
        new("whitebalance", "White Balance", "color", 0x5005, Mode.Set),
        new("imagesize", "Ukuran Foto", "output", 0xD203, Mode.Set),
        new("imagequality", "Kualitas JPEG", "output", 0x5004, Mode.Set),
        new("batterylevel", "Sumber daya", "power", 0xD218, Mode.ReadOnly),
    };

    // Rana dan f-number bertipe "range" (kamera tidak memberi daftar), jadi daftar pilihan memakai tabel dari contoh Sony.
    private static readonly ulong[] ShutterTable =
    {
        0x00000000, 0x012C000A, 0x00FA000A, 0x00C8000A, 0x0096000A, 0x0082000A, 0x0064000A, 0x0050000A, 0x003C000A, 0x0032000A,
        0x0028000A, 0x0020000A, 0x0019000A, 0x0014000A, 0x0010000A, 0x000D000A, 0x000A000A, 0x0008000A, 0x0006000A, 0x0005000A,
        0x0004000A, 0x00010003, 0x00010004, 0x00010005, 0x00010006, 0x00010008, 0x0001000A, 0x0001000D, 0x0001000F, 0x00010014,
        0x00010019, 0x0001001E, 0x00010028, 0x00010032, 0x0001003C, 0x00010050, 0x00010064, 0x0001007D, 0x000100A0, 0x000100C8,
        0x000100FA, 0x00010140, 0x00010190, 0x000101F4, 0x00010320, 0x000103E8, 0x000104E2, 0x00010640, 0x000107D0, 0x000109C4,
        0x00010C80, 0x00010FA0, 0x00011388, 0x00011770, 0x00011900, 0x00011F40,
    };

    private static readonly ulong[] FnumberTable =
    {
        0x6E, 0x78, 0x82, 0x8C, 0xA0, 0xAA, 0xB4, 0xC8, 0xDC, 0xF0, 0xFA, 0x118, 0x140, 0x15E, 0x190, 0x1C2, 0x1F4, 0x230,
        0x276, 0x29E, 0x2C6, 0x320, 0x384, 0x3B6, 0x3E8, 0x44C, 0x514, 0x578, 0x640, 0x708, 0x76C, 0x7D0, 0x898, 0x9C4,
        0xA8C, 0xB54, 0xC80,
    };

    private static string Inv(double v, string fmt = "0.#") => v.ToString(fmt, CultureInfo.InvariantCulture);

    private static string Format(string name, ulong raw)
    {
        switch (name)
        {
            case "iso":
            {
                var iso = (uint)(raw & 0x00FFFFFF); var nr = (uint)((raw >> 24) & 0xF);
                var label = iso == 0x00FFFFFF ? "Auto" : iso.ToString();
                return nr != 0 ? $"{label} NR{nr}" : label;
            }
            case "shutterspeed":
            {
                var v = (uint)raw;
                if (v == 0) return "Bulb";
                var num = v >> 16; var den = v & 0xFFFF;
                if (den == 0) return $"0x{v:X}";
                if (num == 1) return $"1/{den}";
                if (num % den == 0) return (num / den).ToString();
                return Inv((double)num / den);
            }
            case "aperture":
            {
                var f = (ushort)raw;
                return f is 0 or 0xFFFE or 0xFFFF ? "--" : Inv(f / 100.0);
            }
            case "exposurecomp":
            {
                var ev = (short)raw / 1000.0;
                return ev == 0 ? "0" : (ev > 0 ? "+" : "") + Inv(ev);
            }
            case "exposuremode": return Table(ExposureModes, raw);
            case "meteringmode": return Table(Metering, raw);
            case "afmode": return Table(FocusModes, raw);
            case "focusarea": return Table(FocusAreas, raw);
            case "whitebalance": return Table(WhiteBalances, raw);
            case "imagesize": return Table(ImageSizes, raw);
            case "imagequality": return Table(Qualities, raw);
            case "batterylevel":
            {
                var pct = (sbyte)raw;
                return pct < 0 ? "Adaptor AC / tidak diketahui" : $"Baterai {pct}%";
            }
            default: return $"0x{raw:X}";
        }
    }

    private static string Table(Dictionary<ulong, string> map, ulong raw) => map.TryGetValue(raw, out var s) ? s : $"0x{raw:X}";

    private static readonly Dictionary<ulong, string> ExposureModes = new()
    {
        [1] = "M (Manual)", [2] = "P (Program)", [3] = "A (Prioritas aperture)", [4] = "S (Prioritas shutter)",
        [0x8000] = "Auto", [0x8001] = "Auto+", [0x8050] = "Video P", [0x8051] = "Video A", [0x8052] = "Video S", [0x8053] = "Video M",
    };
    private static readonly Dictionary<ulong, string> Metering = new()
    {
        [0x8001] = "Multi", [0x8002] = "Center-weighted", [0x8003] = "Rata-rata layar", [0x8004] = "Spot standar", [0x8005] = "Spot besar", [0x8006] = "Highlight",
    };
    private static readonly Dictionary<ulong, string> FocusModes = new()
    {
        [1] = "Manual Focus", [2] = "AF-S (sekali)", [0x8004] = "AF-C (kontinu)", [0x8005] = "AF-A (otomatis)", [0x8006] = "DMF",
    };
    private static readonly Dictionary<ulong, string> FocusAreas = new()
    {
        [1] = "Wide", [2] = "Zone", [3] = "Center", [0x101] = "Flexible Spot S", [0x102] = "Flexible Spot M", [0x103] = "Flexible Spot L",
        [0x104] = "Expand Flexible Spot", [0x201] = "Tracking Wide", [0x202] = "Tracking Zone", [0x203] = "Tracking Center",
        [0x204] = "Tracking Flexible S", [0x205] = "Tracking Flexible M", [0x206] = "Tracking Flexible L", [0x207] = "Tracking Expand Flexible",
    };
    private static readonly Dictionary<ulong, string> WhiteBalances = new()
    {
        [1] = "Manual", [2] = "Auto", [3] = "One-push", [4] = "Daylight", [5] = "Fluorescent", [6] = "Tungsten", [7] = "Flash",
        [0x8001] = "Fluor. Warm White", [0x8002] = "Fluor. Cool White", [0x8003] = "Fluor. Day White", [0x8004] = "Fluor. Daylight",
        [0x8010] = "Cloudy", [0x8011] = "Shade", [0x8012] = "Suhu warna (K)", [0x8020] = "Custom 1", [0x8021] = "Custom 2",
        [0x8022] = "Custom 3", [0x8023] = "Custom", [0x8030] = "Underwater Auto",
    };
    private static readonly Dictionary<ulong, string> ImageSizes = new() { [1] = "L", [2] = "M", [3] = "S" };
    private static readonly Dictionary<ulong, string> Qualities = new()
    {
        [1] = "JPEG Light", [2] = "JPEG Standard", [3] = "JPEG Fine", [4] = "JPEG Extra Fine", [0x10] = "RAW",
        [0x11] = "RAW + JPEG Light", [0x12] = "RAW + JPEG Standard", [0x13] = "RAW + JPEG Fine", [0x14] = "RAW + JPEG Extra Fine",
        [0x20] = "RAW (kompresi)", [0x23] = "RAW (kompresi) + JPEG Fine", [0x31] = "HEIF Light", [0x32] = "HEIF Standard",
        [0x33] = "HEIF Fine", [0x34] = "HEIF Extra Fine",
    };

    /// <summary>Nilai yang boleh dipilih untuk properti ini, dalam urutan tampil.</summary>
    private static List<ulong> Options(Def d, PtpProp p)
    {
        var list = d.Name switch
        {
            "shutterspeed" => ShutterTable.ToList(),
            "aperture" => FnumberTable.ToList(),
            "iso" => p.Values.Where(v => (v >> 24) == 0).ToList(),
            _ => p.Form == 2 ? p.Values.ToList() : new List<ulong>(),
        };
        if (!list.Contains(p.Current)) list.Insert(0, p.Current);
        return list;
    }

    /// <summary>Urutan langkah dari "kecil" ke "besar" untuk properti yang diubah lewat ControlDevice naik/turun.</summary>
    private static List<ulong> StepOrder(Def d, PtpProp p)
    {
        var l = Options(d, p).Distinct().ToList();
        return d.Name switch
        {
            "iso" => l.OrderBy(v => v == 0x00FFFFFF ? 0UL : v).ToList(),
            "exposurecomp" => l.OrderBy(v => (short)v).ToList(),
            "aperture" => l.OrderBy(v => v).ToList(),
            _ => l, // rana: tabel sudah dari lambat ke cepat
        };
    }

    private PropState Describe(Def d, Dictionary<ushort, PtpProp> props)
    {
        PropState Fail(string why) => new(null, new(), why) { Label = d.Label, Group = d.Group, Writable = false };
        if (!props.TryGetValue(d.Code, out var p)) return Fail("Tidak didukung kamera ini");

        var map = new Dictionary<string, ulong>();
        foreach (var v in Options(d, p))
        {
            var label = Format(d.Name, v);
            while (map.ContainsKey(label)) label += "'";
            map[label] = v;
        }
        _maps[d.Name] = map;
        var current = Format(d.Name, p.Current);
        var writable = d.Mode != Mode.ReadOnly && p.Enabled == 1;
        return new PropState(current, map.Keys.ToList(), p.Enabled == 0 ? "Tidak aktif di mode kamera saat ini" : null)
        {
            Label = d.Label, Group = d.Group, Writable = writable,
        };
    }

    public Task<Dictionary<string, PropState>> GetPropertiesAsync() => Run(() =>
    {
        var result = new Dictionary<string, PropState>();
        if (!_connected)
        {
            foreach (var d in Defs) result[d.Name] = new(null, new(), "Kamera tidak terhubung") { Label = d.Label, Group = d.Group, Writable = false };
            return result;
        }
        var props = Refresh() ?? _props;
        foreach (var d in Defs) result[d.Name] = Describe(d, props);
        return result;
    });

    public Task<Dictionary<string, (bool Ok, string? Error)>> SetPropertiesAsync(Dictionary<string, string> values) => Run(() =>
    {
        var results = new Dictionary<string, (bool, string?)>();
        foreach (var (name, raw) in values)
        {
            var d = Defs.FirstOrDefault(x => x.Name == name);
            if (d == null) { results[name] = (false, "Properti tidak dikenal"); continue; }
            if (!_connected) { results[name] = (false, "Kamera tidak terhubung"); continue; }
            if (d.Mode == Mode.ReadOnly) { results[name] = (false, "Hanya bisa diubah dari dial/menu kamera"); continue; }

            var props = Refresh() ?? _props;
            if (!props.TryGetValue(d.Code, out var p)) { results[name] = (false, "Tidak didukung kamera ini"); continue; }
            if (p.Enabled != 1) { results[name] = (false, "Tidak bisa diubah di mode kamera saat ini (cek mode eksposur M)"); continue; }
            Describe(d, props); // segarkan peta label -> kode
            if (!_maps.TryGetValue(name, out var map) || !map.TryGetValue(raw.Trim(), out var target))
            {
                results[name] = (false, $"Nilai \"{raw}\" tidak tersedia di kamera ini");
                continue;
            }
            results[name] = d.Mode == Mode.Set ? SetDirect(d, p, target) : StepTo(d, target);
        }
        return results;
    });

    private (bool, string?) SetDirect(Def d, PtpProp p, ulong target)
    {
        if (p.Current == target) return (true, null);
        var r = _link.SetProp(d.Code, target, p.Size);
        if (!r.Ok) return (false, $"Kamera menolak nilai ini ({r.Describe()})");
        for (var i = 0; i < 8; i++)
        {
            Thread.Sleep(100);
            if (Refresh() is { } now && now.TryGetValue(d.Code, out var after) && after.Current == target) return (true, null);
        }
        return (false, "Kamera menerima perintah tapi nilainya tidak berubah");
    }

    // ISO/rana/aperture/EV tidak bisa diisi langsung (GetSet=0 di dataset kamera); hanya naik/turun satu langkah lewat
    // ControlDevice. Arah "naik" tidak dijamin searah daftar kita, jadi arah dipelajari dari hasil langkah pertama.
    private (bool, string?) StepTo(Def d, ulong target)
    {
        var sign = _stepSign.GetValueOrDefault(d.Code, 1);
        var stalls = 0;
        for (var i = 0; i < 80; i++)
        {
            var props = Refresh();
            if (props == null || !props.TryGetValue(d.Code, out var p)) return (false, "Kamera tidak merespons");
            if (p.Current == target) return (true, null);

            var order = StepOrder(d, p);
            var ti = order.IndexOf(target);
            var ci = order.IndexOf(p.Current);
            if (ti < 0 || ci < 0) return (false, "Nilai tidak ada di daftar langkah kamera");
            var want = Math.Sign(ti - ci);

            var r = _link.ControlDevice(d.Code, want * sign > 0 ? Up : (ushort)0x00FF);
            if (!r.Ok) return (false, $"Kamera menolak langkah ({r.Describe()}) — cek mode eksposur (M)");
            // Kamera baru menerapkan langkah ISO/rana ~0,7 detik setelah perintah (aperture lebih cepat): tunggu nilainya
            // benar-benar berubah, jangan menyimpulkan "tidak bergerak" terlalu cepat lalu mengirim langkah dobel.
            PtpProp? pa = null;
            for (var w = 0; w < 25; w++)
            {
                Thread.Sleep(100);
                var after = Refresh();
                if (after == null || !after.TryGetValue(d.Code, out var q)) return (false, "Kamera tidak merespons");
                if (q.Current != p.Current) { pa = q; break; }
            }
            if (pa == null)
            {
                if (++stalls >= 2) return (false, "Nilai tidak bisa digeser lagi (batas lensa/kamera atau mode eksposur)");
                continue;
            }
            stalls = 0;
            var moved = Math.Sign(StepOrder(d, pa).IndexOf(pa.Current) - ci);
            if (moved != 0 && moved != want) { sign = -sign; _stepSign[d.Code] = sign; } // arah ternyata terbalik
        }
        return (false, "Gagal mencapai nilai (terlalu banyak langkah)");
    }
}
