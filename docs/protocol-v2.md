# Decimen Optical Transfer Protocol V2

All integer fields are little-endian. A QR symbol contains one 76-byte frame
header followed by exactly `blockLen` fountain bytes.

## Frame header

| Offset | Size | Field | Validation |
|---:|---:|---|---|
| 0 | 4 | ASCII `DOT2` | exact match |
| 4 | 1 | protocol version | `2` |
| 5 | 1 | flags | `0` in this release |
| 6 | 2 | header length | `76` |
| 8 | 16 | transfer ID | generated with `crypto.getRandomValues` |
| 24 | 4 | sequence | unsigned fountain sequence number |
| 28 | 4 | source block count `K` | `1..65536` |
| 32 | 2 | block length | `1..3072` |
| 34 | 2 | reserved | zero |
| 36 | 4 | container length | `1..26 MiB` |
| 40 | 32 | container SHA-256 | immutable across the stream |
| 72 | 4 | frame CRC32C | header bytes `[0,72)` followed by the block |

The following relationship must hold before allocating a decoder:

```text
K = ceil(containerLength / blockLength)
decodedQrLength = 76 + blockLength
```

The transfer ID, flags, K, block length, container length, and SHA-256 form the
immutable stream descriptor. Sequence is intentionally excluded. Once locked,
the receiver ignores frames whose descriptor differs.

The LT pseudorandom seed is CRC32C of the 16-byte transfer ID, interpreted as a
signed 32-bit value by JavaScript integer operations. `shared/fountain.ts` is
the canonical definition of the deterministic robust-soliton distribution and
frame-index selection.

## File container

The reconstructed fountain payload is a versioned file container:

| Offset | Size | Field |
|---:|---:|---|
| 0 | 4 | ASCII `DOF2` |
| 4 | 4 | UTF-8 JSON manifest length |
| 8 | variable | JSON manifest, at most 16 KiB |
| next | remaining | original file bytes |

Manifest fields:

```json
{
  "name": "report.pdf",
  "type": "application/pdf",
  "size": 123456,
  "lastModified": 1700000000000
}
```

The manifest `size` must exactly equal the remaining byte count. SHA-256 in
every frame covers the entire `DOF2` container, including metadata.

## Integrity behavior

1. ZXing must report a valid QR symbol.
2. The V2 parser validates magic, version, lengths, reserved fields, limits,
   K/length consistency, and CRC32C.
3. Only accepted frames enter the fountain decoder.
4. After reconstruction, the receiver verifies the complete container SHA-256.
5. The file container and metadata are parsed only after the digest succeeds.
6. The receiver exposes the file save action only after all checks succeed.

CRC32C handles accidental per-frame corruption. SHA-256 protects the final
container from accidental corruption and practical substitution, but V2 does
not authenticate an authorized sender and does not encrypt screen contents.
