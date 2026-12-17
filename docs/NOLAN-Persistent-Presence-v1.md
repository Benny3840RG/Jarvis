# NOLAN Persistent Presence v1

## Scope

- 5pm Australia/Melbourne: read tomorrow's calendar (read-only), notify Benny's iPhone
- Message daily, even if nothing is on
- One iPhone Shortcut to request a reminder
- ntfy notifications with generic text only; details behind auth over Tailscale
- Persistent delivery tracking, stable ID per reminder
- Off-site heartbeat
- Automated backups
- Apple Reminders fallback, one designated delivery mechanism per reminder
- Out of scope: dashboard, native app, specialists, anything else

## Rules

- An unreadable calendar is reported as a failure, never as empty
- A successful send is not proof of receipt. Notifications have an OK that reports back. No OK in 15 min: one retry, same ID, logged
- For important reminders, prefer a rare duplicate to a miss

## Acceptance tests

1. 14/14 daily check-ins by 17:05
2. No missed reminders; on time = within 5 min
3. No unexplained duplicates
4. Server reboot between approval and due time: still delivered
5. Home internet down at due time: heartbeat alerts within 15 min; reminder sent once on reconnect, marked late (exempt from the 5 min limit)
6. Crash after send, before delivery is recorded: recovers, any resend uses the same ID and is logged
7. Backup restored: pending reminders intact, delivered ones not replayed
8. Apple Reminders fires with server and internet unavailable, tested separately from server delivery
9. No manual repairs for 14 days
   A bug-caused miss resets the 14 days.

## Owner decisions (17 Dec 2026)

These settle the open questions raised against the acceptance tests.

1. **Outage days count.** A day without a successful check-in by 17:05 counts against 14/14, whatever the cause. An unreadable calendar sends a failure notification; that is not a successful check-in. Deliberate outage tests run outside the daily check-in window.
2. **Acknowledgement is separate from delivery.** A sent notification is "delivered to the transport", not "seen". Benny's OK is a separate state. A missing OK does not mean a missed notification, so NOLAN must not nag:
   - normal reminder: never re-sent for a missing OK; recorded as _unconfirmed_ after 15 minutes;
   - important reminder: one re-send with the same ID after 15 minutes without OK, then recorded as _unconfirmed_;
   - never repeated beyond that, and never reported as confirmed without an OK.
     Transport failures (ntfy unreachable or refusing) have their own bounded retry policy, separate from acknowledgement.
3. **Two priorities: normal and important.** Default normal. Reminders explicitly requested as critical, and pilot test reminders, are important.
4. **Approval.** Explicit creation by Benny (Shortcut, HUD, voice, CLI) counts as approval. AI-generated proposals need separate owner approval before they become active reminders.
5. **One designated delivery mechanism per reminder**, chosen at creation: `server` (ntfy) or `apple-reminders`. No automatic switching. Apple Reminders is tested on the physical iPhone, independently of server delivery.

Additional requirements: delivery state is persisted on both JSON and Convex; concurrent workers and duplicate create requests are tested; delivery IDs stay stable across retries, restarts and restores; stale reminders are not replayed indiscriminately; notification content, headers and metadata are generic; no credential is ever exposed through a notification action; existing governance and security controls are preserved; failure-injection and backward-compatibility tests are included.

Rule 3 ("prefer a rare duplicate to a miss") is read together with decision 2: the one important re-send and the resend after an interrupted send are the permitted duplicates. Each is logged against the same delivery ID, so none is unexplained.

## How the tests are measured

| #   | Measured by                                                                     | Simulated (in CI)                                 | Needs live or physical verification         |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------- |
| 1   | Daily check-in log, 14 consecutive days                                         | Not yet built (step 5)                            | 14-day live run                             |
| 2   | Delivery records: `firstSentAt - dueAt ≤ 5 min`, no occurrence without a record | Yes                                               | 14-day live run; ntfy arrival on the iPhone |
| 3   | Delivery records: every `sends > 1` has a logged reason                         | Yes                                               | 14-day live run                             |
| 4   | Reboot between creation and due time                                            | Yes (new process, same files)                     | Real reboot of the server                   |
| 5   | Heartbeat alert ≤ 15 min; one late send on reconnect                            | Late send: yes. Heartbeat: not yet built (step 6) | Real internet outage                        |
| 6   | Crash after send, before record                                                 | Yes (failure injection)                           | Real process kill                           |
| 7   | Restore: pending intact, delivered not replayed                                 | Yes                                               | Restore drill on real data                  |
| 8   | Apple Reminders fires with server and internet down                             | Not testable by the server                        | Physical iPhone only                        |
| 9   | No manual repairs, 14 days                                                      | Not testable in CI                                | 14-day live run                             |

A simulated pass is evidence for the code path only. A test is met only when its live or physical check is witnessed.
