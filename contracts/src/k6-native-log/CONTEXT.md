# Raw k6 log (decision 046)

Public entry index.ts: kind/file names, the 64 KiB file ceiling, the bounded
NativeLogCapture tee and the age gate shared by the backend route and the web.
The capture keeps at most one 64 KiB buffer and never decodes, parses or labels the
bytes. Overflow keeps a UTF-8-safe prefix of at most 65280 bytes and appends one fixed
marker; a stream without real EOF gets the early-end marker instead.
nativeLogReadable: off (0 days) is never readable; a pin keeps it readable; otherwise
readable strictly before Run.requestedAt + days. Unreadable times fail closed.
captureNativeLogDays parses BEETLE_K6_RAW_LOG_DAYS (absent 90, 0 to 365000).
Checks: contracts/test/k6-native-log.test.ts.
