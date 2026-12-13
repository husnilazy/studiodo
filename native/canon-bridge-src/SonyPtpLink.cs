using System.Runtime.InteropServices;
using System.Text;

namespace StudiodoCanonBridge;

// Transport PTP ke kamera Sony lewat WIA (Windows Image Acquisition): perintah PTP dikirim dengan
// IWiaItemExtras::Escape(0x0100), persis seperti contoh "Camera Remote Command" Sony (CameraControlPTP).
// Memakai driver bawaan Windows, jadi TIDAK perlu mengganti driver kamera. Dipakai untuk model yang
// tidak didukung Camera Remote SDK (mis. a6600). Semua COM harus dipanggil dari satu thread STA.

[ComImport, Guid("5eb2502a-8cf1-11d1-bf92-0060081ed811"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IWiaDevMgr
{
    [PreserveSig] int EnumDeviceInfo(int flags, [MarshalAs(UnmanagedType.IUnknown)] out object e);
    [PreserveSig] int CreateDevice([MarshalAs(UnmanagedType.BStr)] string id, [MarshalAs(UnmanagedType.IUnknown)] out object item);
}

[ComImport, Guid("6291EF2C-36EF-4532-876A-8E132593778D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IWiaItemExtras
{
    [PreserveSig] int GetExtendedErrorInfo([MarshalAs(UnmanagedType.BStr)] out string s);
    [PreserveSig] int Escape(uint code, IntPtr inData, uint inSize, IntPtr outData, uint outSize, out uint actual);
    [PreserveSig] int CancelPendingIO();
}

public readonly record struct PtpResult(int Hr, ushort Rc, byte[] Data)
{
    public bool Ok => Hr == 0 && Rc == 0x2001;
    public string Describe() => Hr != 0 ? $"WIA 0x{Hr:X8}" : $"PTP 0x{Rc:X4}";
}

public sealed class PtpDeviceInfo
{
    public string Manufacturer = "";
    public string Model = "";
    public uint VendorExtension;
    public HashSet<ushort> Operations = new();
}

// Satu properti dari SDIOGetAllExtDevicePropInfo. Nilai disimpan sebagai ulong mentah (tanpa tanda).
public sealed class PtpProp
{
    public ushort Code, Type;
    public byte GetSet, Enabled, Form;
    public ulong Default, Current;
    public List<ulong> Values = new();
    public ulong Min, Max, Step;
    public int Size => SonyPtpLink.SizeOf(Type);
}

public sealed class SonyPtpLink : IDisposable
{
    public const ushort OpGetDeviceInfo = 0x1001, OpGetObjectInfo = 0x1008, OpGetObject = 0x1009;
    public const ushort OpConnect = 0x9201, OpGetExtDeviceInfo = 0x9202, OpSetExtProp = 0x9205, OpControl = 0x9207, OpGetAll = 0x9209;
    public const uint ShotObject = 0xFFFFC001, LiveObject = 0xFFFFC002;
    private const uint EscapeVendor = 0x0100;
    private const int InHeader = 38, OutHeader = 30; // PTP_VENDOR_DATA_IN/OUT dari PTPDef.h (packed)

    private object? _item;
    private IWiaItemExtras? _ex;
    public bool IsOpen => _ex != null;
    /// <summary>Alasan Open/GetDeviceInfo terakhir gagal, untuk log dan pesan di layar.</summary>
    public string LastFailure { get; private set; } = "";

    public static int SizeOf(ushort type) => type switch { 1 or 2 => 1, 3 or 4 => 2, 5 or 6 => 4, 7 or 8 => 8, _ => 0 };

    public static List<string> EnumerateDeviceIds()
    {
        var ids = new List<string>();
        var type = Type.GetTypeFromProgID("WIA.DeviceManager");
        if (type == null) return ids;
        dynamic? dm = null;
        try
        {
            dm = Activator.CreateInstance(type);
            foreach (dynamic info in dm!.DeviceInfos) ids.Add((string)info.DeviceID);
        }
        finally { if (dm != null) Marshal.ReleaseComObject(dm); }
        return ids;
    }

    public bool Open(string deviceId)
    {
        Close();
        var mgrType = Type.GetTypeFromCLSID(new Guid("A1F4E726-8CF1-11D1-BF92-0060081ED811"));
        if (mgrType == null) return false;
        var mgr = (IWiaDevMgr)Activator.CreateInstance(mgrType)!;
        try
        {
            var hr = mgr.CreateDevice(deviceId, out var item);
            if (hr != 0) { LastFailure = $"CreateDevice WIA 0x{hr:X8}"; return false; }
            _item = item;
            _ex = item as IWiaItemExtras;
            if (_ex == null) { LastFailure = "perangkat tidak menerima perintah PTP (IWiaItemExtras)"; Close(); return false; }
            return true;
        }
        finally { Marshal.ReleaseComObject(mgr); }
    }

    public void Close()
    {
        _ex = null;
        if (_item != null) { try { Marshal.ReleaseComObject(_item); } catch { } _item = null; }
    }

    public void Dispose() => Close();

    /// <summary>Satu transaksi PTP. write=true: data host->kamera (wdata); false: kamera->host (sampai outCap byte).</summary>
    public PtpResult Tx(ushort op, uint[] prm, bool write, byte[]? wdata = null, int outCap = 0x10000)
    {
        if (_ex == null) return new PtpResult(unchecked((int)0x80004005), 0, Array.Empty<byte>());
        var inSize = InHeader + (wdata?.Length ?? 0);
        var outSize = OutHeader + (write ? 0 : outCap);
        var pin = Marshal.AllocHGlobal(inSize);
        var pout = Marshal.AllocHGlobal(outSize);
        try
        {
            Marshal.Copy(new byte[inSize], 0, pin, inSize);
            Marshal.Copy(new byte[outSize], 0, pout, outSize);
            Marshal.WriteInt16(pin, 0, (short)op);
            for (var i = 0; i < prm.Length && i < 5; i++) Marshal.WriteInt32(pin, 10 + 4 * i, unchecked((int)prm[i]));
            Marshal.WriteInt32(pin, 30, prm.Length);
            Marshal.WriteInt32(pin, 34, write ? 4 : 3); // NEXTPHASE_WRITE_DATA / READ_DATA
            if (wdata != null) Marshal.Copy(wdata, 0, pin + InHeader, wdata.Length);

            var hr = _ex.Escape(EscapeVendor, pin, (uint)inSize, pout, (uint)outSize, out var actual);
            var rc = (ushort)Marshal.ReadInt16(pout, 0);
            var n = Math.Max(0, Math.Min((int)actual, outSize) - OutHeader);
            var data = new byte[n];
            if (n > 0) Marshal.Copy(pout + OutHeader, data, 0, n);
            return new PtpResult(hr, rc, data);
        }
        finally { Marshal.FreeHGlobal(pin); Marshal.FreeHGlobal(pout); }
    }

    // ---- dataset -----------------------------------------------------------------------------

    private static string ReadPtpString(byte[] d, ref int o)
    {
        int n = d[o++];
        if (n == 0) return "";
        var s = Encoding.Unicode.GetString(d, o, (n - 1) * 2);
        o += n * 2;
        return s;
    }

    public PtpDeviceInfo? GetDeviceInfo()
    {
        var r = Tx(OpGetDeviceInfo, Array.Empty<uint>(), false, null, 0x1000);
        if (!r.Ok || r.Data.Length < 30) { LastFailure = $"GetDeviceInfo {r.Describe()}, {r.Data.Length} byte"; return null; }
        try
        {
            var d = r.Data; var o = 2;
            var info = new PtpDeviceInfo { VendorExtension = BitConverter.ToUInt32(d, o) };
            o += 4 + 2;
            ReadPtpString(d, ref o); o += 2;
            var nops = (int)BitConverter.ToUInt32(d, o); o += 4;
            for (var i = 0; i < nops; i++) { info.Operations.Add(BitConverter.ToUInt16(d, o)); o += 2; }
            foreach (var _ in new[] { 0, 1, 2, 3 }) { var n = (int)BitConverter.ToUInt32(d, o); o += 4 + n * 2; } // events, props, capture fmts, image fmts
            info.Manufacturer = ReadPtpString(d, ref o);
            info.Model = ReadPtpString(d, ref o);
            return info;
        }
        catch { return null; }
    }

    /// <summary>Handshake Sony (urutan sama dengan contoh Sony). Mengembalikan null jika sukses, atau teks kegagalan.</summary>
    public string? SdioHandshake()
    {
        foreach (var step in new (ushort op, uint[] prm, string name)[]
        {
            (OpConnect, new uint[] { 1, 0, 0 }, "SDIOConnect(1)"),
            (OpConnect, new uint[] { 2, 0, 0 }, "SDIOConnect(2)"),
            (OpGetExtDeviceInfo, new uint[] { 0xC8 }, "SDIOGetExtDeviceInfo"),
            (OpConnect, new uint[] { 3, 0, 0 }, "SDIOConnect(3)"),
        })
        {
            var r = Tx(step.op, step.prm, false, null, 0x1000);
            if (!r.Ok) return $"{step.name} gagal ({r.Describe()})";
        }
        return null;
    }

    public Dictionary<ushort, PtpProp>? GetAllProps()
    {
        var r = Tx(OpGetAll, Array.Empty<uint>(), false, null, 64 * 1024);
        if (!r.Ok) return null;
        return ParseProps(r.Data);
    }

    public static Dictionary<ushort, PtpProp> ParseProps(byte[] b)
    {
        var map = new Dictionary<ushort, PtpProp>();
        try
        {
            var o = 0;
            var count = BitConverter.ToUInt64(b, o); o += 8;
            for (ulong i = 0; i < count; i++)
            {
                var p = new PtpProp { Code = BitConverter.ToUInt16(b, o), Type = BitConverter.ToUInt16(b, o + 2), GetSet = b[o + 4], Enabled = b[o + 5] };
                o += 6;
                var sz = p.Size;
                if (sz == 0) break; // tipe tak dikenal (string/array): panjang tak bisa dilewati dengan aman
                ulong Rd() { ulong v = 0; for (var k = 0; k < sz; k++) v |= (ulong)b[o + k] << (8 * k); o += sz; return v; }
                p.Default = Rd(); p.Current = Rd();
                p.Form = b[o++];
                if (p.Form == 1) { p.Min = Rd(); p.Max = Rd(); p.Step = Rd(); }
                else if (p.Form == 2)
                {
                    var n = BitConverter.ToUInt16(b, o); o += 2;
                    for (var k = 0; k < n; k++) p.Values.Add(Rd());
                }
                map[p.Code] = p;
            }
        }
        catch (ArgumentException) { /* data terpotong: pakai yang sudah terbaca */ }
        return map;
    }

    public PtpResult ControlDevice(ushort prop, ushort value) =>
        Tx(OpControl, new uint[] { prop }, true, BitConverter.GetBytes(value));

    public PtpResult SetProp(ushort prop, ulong value, int size)
    {
        var bytes = new byte[size];
        for (var i = 0; i < size; i++) bytes[i] = (byte)(value >> (8 * i));
        return Tx(OpSetExtProp, new uint[] { prop }, true, bytes);
    }

    /// <summary>Ukuran + nama file objek (mis. foto terakhir di 0xFFFFC001) dari GetObjectInfo.</summary>
    public (uint size, string name)? GetObjectInfo(uint handle)
    {
        var r = Tx(OpGetObjectInfo, new[] { handle }, false, null, 0x1000);
        if (!r.Ok || r.Data.Length < 53) return null;
        var o = 52;
        try { return (BitConverter.ToUInt32(r.Data, 8), ReadPtpString(r.Data, ref o)); }
        catch { return (BitConverter.ToUInt32(r.Data, 8), ""); }
    }

    public byte[]? GetObject(uint handle, int size)
    {
        var r = Tx(OpGetObject, new[] { handle }, false, null, size + 0x100);
        return r.Ok ? r.Data : null;
    }
}
