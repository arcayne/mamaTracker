# Device notes: OnePlus and OxygenOS

What an overnight test on a OnePlus 9 Pro (Android 14, OxygenOS 14) showed, and what the app does about it. The design calls this test "gate 2" (section 13); the test app is in `spike/`. Other makers have their own versions of these settings: check them before you trust background tracking on a phone.

## What worked

With the phone idle on battery all night, and the app excluded from battery optimisation:

- **Start after a restart.** The foreground service started from `BOOT_COMPLETED`, without the app being opened. With a screen lock set, Android sends that broadcast only after the first unlock, so tracking resumes at the first unlock after a restart.
- **Hourly exact alarm.** `setExactAndAllowWhileIdle` fired every hour in deep sleep, within a fraction of a second of its due time.
- **Fresh location in deep sleep.** Each hourly request returned a current location within about a second.
- **Network callback.** The app was told at once when the network went away and came back.

## What needed a setting changed

**"Sleep standby optimisation" cuts the network at night.** With this setting on, the phone dropped its mobile data from about midnight to about 6:00. Alarms still fired and locations were still read, but nothing could be uploaded and high-priority push messages did not arrive until the morning.

Switch it off: Settings > Battery > More settings > "Sleep standby optimisation". The app's setup checklist asks for this.

## Other things seen

- **Exact alarms move onto a 5-minute grid.** As the phone goes idle, OxygenOS can move an exact alarm onto a 5-minute grid of time since boot, so one alarm can fire a few minutes early or late. The app uses exact alarms only for intervals of 15 minutes or more, with one exception: the 5-minute re-check of a very low battery. The grid does no harm there, because nothing depends on when the re-check comes. It only brings the server a second reading sooner, and if it comes too early to count as one, the next 15-minute alarm does instead.
- **The battery gauge can jump.** The reported battery level changed by tens of percent after a restart and wandered during the morning. Treat the battery figure in alerts as a rough guide.

## Settings the checklist asks for on a OnePlus

- Battery optimisation off for the app.
- "Pause app activity if unused" off.
- Background activity and auto-launch allowed on the app's info page.
- The app locked in the recent-apps view, so "Clear all" skips it.
- "Sleep standby optimisation" off.
