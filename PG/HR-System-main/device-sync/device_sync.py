"""
ZKTeco K60 Pro -> HR backend sync.

Pulls attendance records from the fingerprint device (same pyzk code as the Excel version)
and POSTs them to the backend, which stores them in the database.
The frontend then reads them from the backend.

Install:  pip install pyzk
Run:      python device_sync.py

Settings come from environment variables (defaults in brackets):
  DEVICE_IP        [192.168.2.201]
  DEVICE_PORT      [4370]
  POLL_INTERVAL    [30]                       seconds between syncs
  BACKEND_URL      [http://localhost:8082]    backend address (docker-compose maps 8082 -> 8080)
  DEVICE_API_KEY   (required)                 must equal DEVICE_API_KEY on the backend
  SYNC_FROM_DATE   [first day of this month]  YYYY-MM-DD, or "all" for the device's whole history
  LOOKBACK_DAYS    [2]                        after the first pass, re-send this many recent days
                                              (the backend ignores duplicates, so this is safe)

Note: every NEW check-in the backend stores goes through the normal late rules, including the
automatic payroll deduction. That is why the first pass only goes back to SYNC_FROM_DATE.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta

from zk import ZK

DEVICE_IP = os.getenv("DEVICE_IP", "192.168.2.201")
DEVICE_PORT = int(os.getenv("DEVICE_PORT", "4370"))
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL", "30"))
BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:8082").rstrip("/")
API_KEY = os.getenv("DEVICE_API_KEY", "")
LOOKBACK_DAYS = int(os.getenv("LOOKBACK_DAYS", "2"))
BATCH_SIZE = 500  # backend accepts at most 500 punches per request

ENDPOINT = f"{BACKEND_URL}/api/integrations/device/punches"


def parse_sync_from():
    """Returns the earliest date to import on the first pass (None = everything)."""
    value = os.getenv("SYNC_FROM_DATE", "").strip().lower()
    if value == "all":
        return None
    if not value:
        return date.today().replace(day=1)
    try:
        return date.fromisoformat(value)
    except ValueError:
        sys.exit(f"[-] SYNC_FROM_DATE must be YYYY-MM-DD or 'all', got: {value}")


def post_batch(entries):
    """Send one batch to the backend. Raises on any failure so the caller knows it was not stored."""
    body = json.dumps({"entries": entries}).encode("utf-8")
    request = urllib.request.Request(
        ENDPOINT,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "X-API-Key": API_KEY},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        if error.code in (401, 403):
            raise RuntimeError(
                "Backend rejected the API key. Check DEVICE_API_KEY here and on the server."
            ) from error
        raise RuntimeError(f"Backend returned HTTP {error.code}: {detail}") from error


def sync_attendance(cutoff):
    """Read the device and send every record at or after `cutoff` (a date, or None for all)."""
    zk = ZK(DEVICE_IP, port=DEVICE_PORT, timeout=10, force_udp=False, ommit_ping=True)
    conn = None

    try:
        conn = zk.connect()
        print("[+] Connected to ZKTeco K60 Pro")
        records = conn.get_attendance()
    finally:
        if conn is not None:
            conn.disconnect()
            print("[+] Disconnected from device")

    entries = []
    for record in records:
        timestamp = record.timestamp
        if not isinstance(timestamp, datetime):
            print(f"[!] Skipped invalid timestamp for ID {record.user_id}")
            continue
        if cutoff is not None and timestamp.date() < cutoff:
            continue
        entries.append({
            "machineId": str(record.user_id),
            "timestamp": timestamp.isoformat(timespec="seconds"),
            # pyzk: record.punch is the punch state (0 check-in, 1 check-out);
            # record.status is how the user verified (finger, card, ...).
            "punchCode": int(record.punch),
        })

    if not entries:
        print("[*] Nothing to send")
        return

    entries.sort(key=lambda e: e["timestamp"])

    recorded = duplicates = rejected = 0
    unknown_ids = set()
    for start in range(0, len(entries), BATCH_SIZE):
        result = post_batch(entries[start:start + BATCH_SIZE])
        recorded += result["recorded"]
        duplicates += result["duplicates"]
        rejected += result["rejected"]
        unknown_ids.update(result.get("unknownMachineIds", []))

    print(f"[*] Sent {len(entries)} | new: {recorded} | already stored: {duplicates} | rejected: {rejected}")
    if unknown_ids:
        print(
            "[!] Not linked to an active employee (set their Machine ID in the HR system): "
            + ", ".join(sorted(unknown_ids))
        )


def main():
    if not API_KEY:
        sys.exit("[-] DEVICE_API_KEY is not set. Set it to the same value as on the backend.")

    first_pass_from = parse_sync_from()
    print("[*] Attendance sync started")
    print(f"[*] Backend: {ENDPOINT}")
    print(f"[*] Checking every {POLL_INTERVAL} seconds")
    print(
        "[*] First pass imports from: "
        + (first_pass_from.isoformat() if first_pass_from else "the device's whole history")
    )
    print("[*] Press Ctrl+C to stop")

    first_pass_done = False
    while True:
        try:
            if first_pass_done:
                cutoff = date.today() - timedelta(days=LOOKBACK_DAYS)
                if first_pass_from is not None:
                    cutoff = max(cutoff, first_pass_from)
            else:
                cutoff = first_pass_from

            sync_attendance(cutoff)
            first_pass_done = True  # only after a fully successful pass, so a failed first pass is retried in full

        except KeyboardInterrupt:
            print("\n[*] Program stopped")
            break

        except Exception as error:
            print(f"[-] Error: {error}")

        try:
            time.sleep(POLL_INTERVAL)
        except KeyboardInterrupt:
            print("\n[*] Program stopped")
            break


if __name__ == "__main__":
    main()
