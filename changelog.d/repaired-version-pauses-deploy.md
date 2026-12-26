section: Changed

- **A deploy typed before a repair is paused for the desk.** When the version it waited
  for turned green with repairs, it ends `paused` instead of shipping by itself, and
  `mc deploy` typed again ships it. A version green without repairs ships as before.
