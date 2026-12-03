package com.sbtltv.sbtlnative

// Which of Android's onTrimMemory levels reach the app (the data worker then closes job workers after their running
// job): RUNNING_CRITICAL (15) while in front, and BACKGROUND (40) and above. RUNNING_MODERATE/LOW are early hints, and
// UI_HIDDEN (20) only means the app left the screen (AppState already says so). Android 14+ (API 34) stops sending the
// RUNNING_* levels: there only the background levels arrive (Fire OS on the stick is Android 11).
object TrimLevels {
  private const val RUNNING_CRITICAL = 15
  private const val BACKGROUND = 40
  fun forward(level: Int): Boolean = level == RUNNING_CRITICAL || level >= BACKGROUND
}
