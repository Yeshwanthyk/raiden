import SwiftUI

/// What the app shows instead of the web workspace when the network is gone.
/// It is read-only on purpose: every write still needs the live server.
struct OfflineLibrary: View {
  let server: Server
  let snapshot: OfflineSnapshot
  let failure: String
  let retry: () -> Void
  let clear: () -> Void
  let position: (String, Double) -> Void

  var body: some View {
    List {
      Section {
        VStack(alignment: .leading, spacing: 8) {
          Label("No connection", systemImage: "wifi.slash").font(.headline)
          Text("Showing the copy saved \(latestLabel). Reconnect to read current conversations.")
            .font(.callout).foregroundStyle(.secondary)
          Text(failure).font(.footnote).foregroundStyle(.tertiary)
          Button("Try again", action: retry).buttonStyle(.bordered)
            .accessibilityHint("Reloads \(server.name)")
        }
        .padding(.vertical, 4)
      }

      Section("Saved for offline reading") {
        ForEach(snapshot.pinnedFirst) { item in
          NavigationLink {
            OfflineReader(item: item, position: { position(item.id, $0) })
          } label: {
            row(item)
          }
        }
      }

      Section {
        Text("A read-only copy on this device. Replying, sending and Box actions need \(server.name).")
          .font(.footnote).foregroundStyle(.secondary)
        Button("Clear saved copy", role: .destructive, action: clear)
      }
    }
    .background(.background)
  }

  private func row(_ item: OfflineItem) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        if item.pinned {
          Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary)
            .accessibilityLabel("Pinned")
        }
        Text(item.title).lineLimit(2)
      }
      HStack(spacing: 6) {
        Text(item.kind == .chat ? "Chat" : "Box")
        Text("·")
        Text(format(item.savedAt))
        if item.position > 0.005 {
          Text("·")
          Text("\(Int((item.position * 100).rounded()))% read")
        }
      }
      .font(.caption).foregroundStyle(.secondary)
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .combine)
  }

  private var latestLabel: String {
    snapshot.items.map(\.savedAt).max().map(format) ?? "earlier"
  }

  private func format(_ date: Date) -> String {
    date.formatted(date: .abbreviated, time: .shortened)
  }
}

private struct OfflineReader: View {
  let item: OfflineItem
  let position: (Double) -> Void

  var body: some View {
    OfflineText(text: item.text, position: item.position, onScroll: position)
      .navigationTitle(item.title)
      .navigationBarTitleDisplayMode(.inline)
      .safeAreaInset(edge: .bottom) {
        Text("Read-only copy · saved \(item.savedAt.formatted(date: .abbreviated, time: .shortened))")
          .font(.caption).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity).padding(.vertical, 6)
          .background(.bar)
      }
  }
}

private struct OfflineText: UIViewRepresentable {
  let text: String
  let position: Double
  let onScroll: (Double) -> Void

  func makeUIView(context: Context) -> RestoringTextView {
    let view = RestoringTextView()
    view.restore = position
    view.isEditable = false
    view.isSelectable = true
    view.alwaysBounceVertical = true
    view.backgroundColor = .clear
    view.font = .preferredFont(forTextStyle: .body)
    view.adjustsFontForContentSizeCategory = true
    view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
    view.text = text
    view.delegate = context.coordinator
    return view
  }

  func updateUIView(_ view: RestoringTextView, context: Context) {
    if view.text != text { view.text = text }
    context.coordinator.onScroll = onScroll
  }

  func makeCoordinator() -> Coordinator {
    Coordinator(onScroll: onScroll)
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate {
    var onScroll: (Double) -> Void

    init(onScroll: @escaping (Double) -> Void) {
      self.onScroll = onScroll
    }

    // Each position is written to disk, so wait for the scroll to settle.
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) {
      if !willDecelerate { settled(scrollView) }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settled(scrollView) }

    func scrollViewDidScrollToTop(_ scrollView: UIScrollView) { settled(scrollView) }

    private func settled(_ scrollView: UIScrollView) {
      let range = scrollView.contentSize.height - scrollView.bounds.height
      guard range > 1 else { return }
      onScroll(min(max(scrollView.contentOffset.y / range, 0), 1))
    }
  }
}

private final class RestoringTextView: UITextView {
  var restore: Double = 0
  private var restored = false

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !restored, restore > 0, bounds.height > 0 else { return }
    let range = contentSize.height - bounds.height
    guard range > 1 else { return }
    restored = true
    setContentOffset(CGPoint(x: 0, y: range * min(restore, 1)), animated: false)
  }
}
