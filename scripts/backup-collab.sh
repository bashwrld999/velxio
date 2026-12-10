#!/usr/bin/env bash
# Stopped-state backup for a self-hosted Velxio data directory.
#
# Usage:
#   ./scripts/backup-collab.sh [output-dir]
#
# It refuses to run while the Compose stack is up, because SQLite files are
# only guaranteed consistent once the writers have stopped. Stop first:
#   docker compose down
# then run this, then bring the stack back up.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DATA_DIR="${DATA_DIR:-$ROOT/data}"
OUT_DIR="${1:-$ROOT/backups}"

if command -v docker >/dev/null 2>&1; then
  if docker compose ps --status running --quiet velxio 2>/dev/null | grep -q .; then
    echo "Velxio is still running. Stop it first: docker compose down" >&2
    exit 1
  fi
fi

if [ ! -d "$DATA_DIR" ]; then
  echo "No data directory at $DATA_DIR" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="$OUT_DIR/velxio-data-$STAMP.tar.gz"

tar -C "$(dirname "$DATA_DIR")" -czf "$ARCHIVE" "$(basename "$DATA_DIR")"
(
  cd "$OUT_DIR"
  sha256sum "$(basename "$ARCHIVE")" > "$(basename "$ARCHIVE").sha256"
)

echo "Backup written: $ARCHIVE"
echo "Checksum:       $ARCHIVE.sha256"
echo
echo "To restore (this deletes the current data directory):"
echo "  1. docker compose down"
echo "  2. mv \"$DATA_DIR\" \"$DATA_DIR.broken-\$STAMP\""
echo "  3. tar -xzf \"$ARCHIVE\" -C \"$(dirname "$DATA_DIR")\""
echo "  4. docker compose up -d"
