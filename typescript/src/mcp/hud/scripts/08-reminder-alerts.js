        // Reminder alerts (owner ask, 12 Dec 2026): a reminder that falls due while this page is open is spoken and shown once.
        // Announced reminders are remembered for this page only: the HUD keeps browser storage for display preferences.
        const HUD_REMINDER_ALERT_WINDOW_MS = 120000;
        // Key "id@dueAt" to dueAt. A key is forgotten once its reminder leaves the window, when it can no longer be due.
        const hudAnnouncedReminders = new Map();
        // Only reminders that fall due after this page opened are announced, so opening or reloading the HUD never replays one.
        const hudReminderAlertsSince = Date.now();
        let hudVoice = null;
        function dueHudReminderAlerts(reminders, now, alerted, windowMs, since) { return (reminders || []).filter((reminder) => reminder && typeof reminder.id === "string" && typeof reminder.dueAt === "number" && reminder.dueAt >= since && reminder.dueAt <= now && now - reminder.dueAt <= windowMs && !alerted.has(reminder.id + "@" + reminder.dueAt)).sort((a, b) => a.dueAt - b.dueAt); }
        function checkReminderAlerts(now = Date.now()) {
          if (!state.remindersLoaded) return;
          for (const [key, dueAt] of hudAnnouncedReminders) if (now - dueAt > HUD_REMINDER_ALERT_WINDOW_MS) hudAnnouncedReminders.delete(key);
          const due = dueHudReminderAlerts(state.reminders, now, hudAnnouncedReminders, HUD_REMINDER_ALERT_WINDOW_MS, hudReminderAlertsSince);
          if (!due.length) return;
          const reminder = due[0];
          // Speech waits up to a minute for NOLAN to finish a reply, then the reminder cuts in.
          if (hudVoice && hudVoice.busy() && now - reminder.dueAt < 60000) return;
          hudAnnouncedReminders.set(reminder.id + "@" + reminder.dueAt, reminder.dueAt);
          const title = String(reminder.title || "Reminder");
          toast("Reminder: " + title);
          activity("Reminder due", title);
          if (hudVoice) hudVoice.speak("Reminder. " + title);
        }
