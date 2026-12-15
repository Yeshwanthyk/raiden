package com.margelo.nitro.app.raidenauth

class HybridRaidenAuth : HybridRaidenAuthSpec() {
  override fun getMessage(): String = "Hello from RaidenAuth"

  companion object : HybridRaidenAuthSpec.Companion {
    override fun constructor() = HybridRaidenAuth()
  }
}
