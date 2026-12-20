// Connection controls never enter the model operation schema.
using System.Text.Json;

namespace DeepSeek.Cua.Protocol;

public enum NativeControl { Close, Shutdown, Cancel, CompletedCancel }

/// <summary>Cancellation identifies the latest request, including a completed request whose reply the client discarded.</summary>
public static class NativeControlFrame
{
    public static NativeControl Parse(JsonElement value, string? requestId, bool completed = false)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type)
            || type.ValueKind != JsonValueKind.String)
            throw new NativeFailure("INVALID_REQUEST", "Expected a native connection control");
        if (type.GetString() == "close" && value.EnumerateObject().Count() == 1) return NativeControl.Close;
        // A Host that is exiting asks the shared service to end with it; a plain close only ends the connection.
        if (type.GetString() == "close" && value.EnumerateObject().Count() == 2
            && value.TryGetProperty("shutdown", out var shutdown) && shutdown.ValueKind == JsonValueKind.True)
            return NativeControl.Shutdown;
        if (type.GetString() == "cancel" && value.EnumerateObject().Count() == 2
            && value.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
            && !string.IsNullOrEmpty(requestId) && id.GetString() == requestId)
            return completed ? NativeControl.CompletedCancel : NativeControl.Cancel;
        throw new NativeFailure("INVALID_REQUEST", "Cancellation requires a matching request; close accepts no fields");
    }
}
