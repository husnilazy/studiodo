namespace StudiodoCanonBridge;

public sealed record PropState(string? Value, List<string> Choices, string? Error)
{
    /// <summary>Nama tampilan, grup UI ("exposure"/"focus"/"color"/"output"), dan apakah bisa diubah dari PC.</summary>
    public string? Label { get; init; }
    public string Group { get; init; } = "other";
    public bool Writable { get; init; } = true;
}

// Satu mesin kamera (Canon EDSDK, Sony Camera Remote SDK, ...). Semua implementasi
// memegang thread kamera sendiri; pemanggil HTTP boleh memanggil dari thread mana pun.
/// <summary>Mesin yang bisa menyerahkan file RAW (bukan hanya JPEG). Opsional; mesin lain tetap JPEG saja.</summary>
public interface IRawCapture
{
    /// <summary>raw=true: kembalikan file RAW bila kamera membuatnya (RAW atau RAW+JPEG), selain itu JPEG.</summary>
    Task<byte[]> CaptureAsync(TimeSpan timeout, bool raw);
}

/// <summary>
/// Mesin yang bisa menyerahkan jepretan dari tombol kamera / remote (mode tether). Hanya aktif selama pemanggil
/// terus bertanya; kiosk tidak pernah memanggilnya, jadi perilaku lama tidak berubah.
/// </summary>
public interface ITetherCapture
{
    /// <summary>Foto berikutnya yang belum diambil, atau null. Ganti session = foto yang tertahan sebelumnya dibuang.</summary>
    byte[]? NextTethered(string session);
}

public interface ICameraBackend : IDisposable
{
    string Engine { get; }
    bool Connected { get; }
    string CameraName { get; }
    string? LastError { get; }
    /// <summary>"ready" (terhubung), "asleep" (kamera tidur/mati setelah pernah terhubung) atau "none".</summary>
    string State { get; }

    Task<byte[]> CaptureAsync(TimeSpan timeout);
    /// <summary>Bangunkan/siapkan kamera untuk sesi: tahan agar tidak tidur sampai holdSeconds dan nyalakan live view.</summary>
    Task<bool> PrepareAsync(TimeSpan hold);
    /// <summary>Kamera kembali idle: matikan live view supaya sensor dingin (kamera boleh tidur sesuai timernya).</summary>
    Task StandbyAsync();
    Task<bool> FocusAsync();
    /// <summary>Geser fokus manual dekat/jauh (step 1-3). Tidak semua mesin mendukung.</summary>
    Task<bool> DriveFocusAsync(bool far, int step);
    Task<bool> StartLiveAsync(TimeSpan wait);
    Task StopLiveAsync();
    byte[]? LatestLiveFrame();
    Task<Dictionary<string, PropState>> GetPropertiesAsync();
    Task<Dictionary<string, (bool Ok, string? Error)>> SetPropertiesAsync(Dictionary<string, string> values);
}
