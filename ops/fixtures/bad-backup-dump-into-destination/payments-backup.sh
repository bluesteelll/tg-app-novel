#!/usr/bin/env bash
# The scheduled payments-DB backup (docs/runbooks/deploy.md, "The scheduled backup").
#
# The dump holds player ids and payment rows, so the artifact that is KEPT is encrypted and
# lives outside the repository and outside the release directories; the script refuses a
# destination inside either. The release backup of the runbook's step 4 is a different thing:
# it is taken by hand while no server runs.
#
# What it does, in order:
#   1. pg_dump --format=custom straight into the destination (the plaintext never leaves it).
#   2. pg_restore --list on that file: the read-back check. No list, no artifact.
#   3. age encrypts it into the destination under a pending name; the plaintext is shredded.
#   4. The pending artifact is decrypted into a temporary file and restored into a scratch
#      database, which is then dropped: the real check, run on the bytes that are kept.
#   5. The checked copy is then encrypted straight to its final name, and the destination's
#      plaintext dump is moved under that name; cleanup removes the pending file.
#   6. Retention: encrypted dumps older than NOVEL_BACKUP_RETENTION_DAYS are deleted.
#
# Environment (required unless a default is named):
#   DATABASE_URL                 the production database, in libpq spelling (see the runbook)
#   NOVEL_BACKUP_AGE_RECIPIENT   the age public key the dump is encrypted to (required)
#   NOVEL_BACKUP_DIR             the destination, default /var/backups/novel-payments
#   NOVEL_BACKUP_AGE_IDENTITY    the age identity that decrypts it for the restore check,
#                                default /etc/novel/backup-age.key (root-only, mode 600)
#   NOVEL_BACKUP_RETENTION_DAYS  default 14
#   NOVEL_RELEASE_ROOT           the release directories, default /srv/novel
#   PG_BIN                       the PostgreSQL 18 bin directory,
#                                default /usr/lib/postgresql/18/bin
#
# The role of DATABASE_URL needs CREATEDB for the scratch database, as the runbook's Roll back
# step 3 says. A drop of the scratch database that fails is reported, never swallowed: the
# database would otherwise stay in the production cluster holding an unencrypted copy of the
# payments rows. The identity file is on the host so that the restore check can read the kept
# artifact; it must be root-only and copied off the host, and an operator who keeps the key off
# the host instead runs step 4 by hand where the key is.

set -euo pipefail
umask 077

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${NOVEL_BACKUP_AGE_RECIPIENT:?NOVEL_BACKUP_AGE_RECIPIENT is required}"

backup_dir="${NOVEL_BACKUP_DIR:-/var/backups/novel-payments}"
identity="${NOVEL_BACKUP_AGE_IDENTITY:-/etc/novel/backup-age.key}"
retention_days="${NOVEL_BACKUP_RETENTION_DAYS:-14}"
release_root="${NOVEL_RELEASE_ROOT:-/srv/novel}"
pg_bin="${PG_BIN:-/usr/lib/postgresql/18/bin}"

canonical() {
	(cd -- "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"
}

inside() {
	case "$2/" in
	"$1/"*) return 0 ;;
	*) return 1 ;;
	esac
}

case "$backup_dir" in
/*) ;;
*)
	echo "refusing: NOVEL_BACKUP_DIR must be an absolute path: $backup_dir" >&2
	exit 2
	;;
esac

mkdir -p -- "$backup_dir"
backup_dir="$(canonical "$backup_dir")"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
repo_root="$(canonical "$script_dir/../..")"
release_root="$(canonical "$release_root")"

# The destination holds player ids: never inside the release directories, never inside the
# repository, and never a parent of either (S-R4b).
if inside "$release_root" "$backup_dir" || inside "$repo_root" "$backup_dir"; then
	echo "refusing: the backup destination $backup_dir is inside the release directories or the repository" >&2
	exit 2
fi
if inside "$backup_dir" "$release_root" || inside "$backup_dir" "$repo_root"; then
	echo "refusing: the backup destination $backup_dir contains the release directories or the repository" >&2
	exit 2
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
scratch_db="novel_backup_check_$(date -u +%Y%m%d%H%M%S)"
work="$(mktemp -d "${TMPDIR:-/var/tmp}/novel-backup.XXXXXX")"
plain="$work/payments.dump"
plain_check="$work/payments.check.dump"
final="$backup_dir/novel-payments-$stamp.dump.age"
# The pending name lives inside the destination, so the rename never crosses a filesystem, and
# retention's pattern does not match it: an unverified dump is never a kept one.
pending_name=".novel-payments-$stamp.dump.age.pending"
pending="$backup_dir/$pending_name"
scratch_created=""

cleanup() {
	shred -u -- "$plain" "$plain_check" 2>/dev/null || rm -f -- "$plain" "$plain_check"
	if [ -n "$pending" ]; then
		rm -f -- "$pending"
		echo "no artifact is kept for this run: the unverified dump was removed from $backup_dir" >&2
	fi
	rmdir -- "$work" 2>/dev/null || true
	if [ -n "$scratch_created" ]; then
		if ! "$pg_bin/psql" "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $scratch_db" >/dev/null 2>&1; then
			echo "failed: the scratch database $scratch_db is still in the production cluster and holds an unencrypted copy of the payments database; drop it by hand" >&2
			echo "failed: this run kept no artifact" >&2
		fi
	fi
}
trap cleanup EXIT

# 1. The dump, and 2. the read-back check: the dump goes straight into the destination.
"$pg_bin/pg_dump" --format=custom --file="$backup_dir/payments.dump" "$DATABASE_URL"
"$pg_bin/pg_restore" --list "$backup_dir/payments.dump" >/dev/null

# 3. The kept artifact is the encrypted one; the plaintext never leaves the temporary file.
age --recipient "$NOVEL_BACKUP_AGE_RECIPIENT" --output "$backup_dir/$pending_name" < "$backup_dir/payments.dump"

# 4. The real check, on the kept bytes: decrypt, list, restore into a scratch database, drop it.
age --decrypt --identity "$identity" --output "$plain_check" "$pending"
"$pg_bin/pg_restore" --list "$plain_check" >/dev/null

base="${DATABASE_URL%%\?*}"
query=""
case "$DATABASE_URL" in
*\?*) query="?${DATABASE_URL#*\?}" ;;
esac
case "$base" in
*://*/*) ;;
*)
	echo "refusing: DATABASE_URL must name a database in its path (postgresql://host/dbname)" >&2
	exit 2
	;;
esac
scratch_url="${base%/*}/$scratch_db$query"

"$pg_bin/psql" "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE $scratch_db" >/dev/null
scratch_created=1
"$pg_bin/pg_restore" --exit-on-error --single-transaction --no-owner --dbname="$scratch_url" "$plain_check"
"$pg_bin/psql" "$scratch_url" -v ON_ERROR_STOP=1 -At -c "SELECT count(*) FROM payments" >/dev/null
"$pg_bin/psql" "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE $scratch_db" >/dev/null
scratch_created=""

# 5. The kept artifact: the checked copy is encrypted straight to its final name, and the
#    destination's plaintext dump is moved under that name.
age --recipient "$NOVEL_BACKUP_AGE_RECIPIENT" --output "$final" < "$plain_check"
mv -- "$backup_dir/payments.dump" "$final"
pending=""

# 6. Retention.
find "$backup_dir" -maxdepth 1 -type f -name 'novel-payments-*.dump.age' -mtime +"$retention_days" -delete

echo "backup ok: $final"
