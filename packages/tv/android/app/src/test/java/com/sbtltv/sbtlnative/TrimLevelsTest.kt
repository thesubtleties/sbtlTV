package com.sbtltv.sbtlnative

import org.junit.Assert.assertEquals
import org.junit.Test

class TrimLevelsTest {
  // ComponentCallbacks2 levels: RUNNING_MODERATE 5, RUNNING_LOW 10, RUNNING_CRITICAL 15, UI_HIDDEN 20, BACKGROUND 40,
  // MODERATE 60, COMPLETE 80.
  @Test fun `only critical-in-front and background levels reach the app`() {
    assertEquals(listOf(15, 40, 60, 80), listOf(5, 10, 15, 20, 40, 60, 80).filter { TrimLevels.forward(it) })
  }
}
