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
