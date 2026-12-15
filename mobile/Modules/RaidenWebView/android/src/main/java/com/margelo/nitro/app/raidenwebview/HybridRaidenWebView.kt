package com.margelo.nitro.app.raidenwebview

class HybridRaidenWebView : HybridRaidenWebViewSpec() {
  override fun getMessage(): String = "Hello from RaidenWebView"

  companion object : HybridRaidenWebViewSpec.Companion {
    override fun constructor() = HybridRaidenWebView()
  }
}
