import SwiftUI

@main
struct RaidenApp: App {
  @State private var servers = Servers()

  var body: some Scene {
    WindowGroup { ServerPicker(servers: servers) }
  }
}

struct ServerPicker: View {
  let servers: Servers
  @State private var selection: Server?
  @State private var removal: Server?
  @State private var removing = false
  @State private var address = ""
  @State private var error: String?
  @FocusState private var editing: Bool

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 24) {
          VStack(alignment: .leading, spacing: 12) {
            if let icon = UIImage(named: "apple-touch-icon") {
              Image(uiImage: icon)
                .resizable()
                .frame(width: 64, height: 64)
                .clipShape(.rect(cornerRadius: 15))
                .accessibilityHidden(true)
            }
            Text("Raiden").font(.largeTitle.bold())
            Text("Choose a server. Each one keeps its own Cloudflare sign-in.")
              .foregroundStyle(.secondary)
          }

          if !servers.saved.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
              Text("Saved servers").font(.headline)
              ForEach(servers.saved) { server in
                savedRow(server)
              }
            }
          }

          connectionForm
        }
        .buttonStyle(.plain)
        .frame(maxWidth: 480)
        .padding(24)
        .frame(maxWidth: .infinity)
        .disabled(removing)
      }
      .background(Color(uiColor: .systemGroupedBackground))
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle("Servers")
      .toolbar(.hidden, for: .navigationBar)
      .navigationDestination(item: $selection) { server in
        Workspace(server: server).id(server.id)
      }
      .confirmationDialog(
        "Forget server?",
        isPresented: Binding(
          get: { removal != nil }, set: { if !$0 { removal = nil } }
        ), presenting: removal
      ) { server in
        Button("Forget \(server.name)", role: .destructive) {
          removing = true
          Task {
            defer { removing = false }
            do { try await servers.forget(server) } catch {
              self.error =
                "Couldn’t clear this sign-in. Close any windows using this server and try again."
            }
          }
        }
      } message: { _ in
        Text(
          "This removes the address, sign-in, local website data and any saved offline copy from this device. Conversations on the server stay intact."
        )
      }
    }
  }

  private func savedRow(_ server: Server) -> some View {
    HStack(spacing: 0) {
      Button {
        selection = server
      } label: {
        HStack {
          Image(systemName: "server.rack").foregroundStyle(.secondary)
          Text(server.name).multilineTextAlignment(.leading)
          Spacer()
          Image(systemName: "chevron.right").font(.caption.bold())
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 54)
        .contentShape(Rectangle())
      }
      .contextMenu {
        Button("Connect", systemImage: "arrow.right.circle") { selection = server }
        Button("Copy address", systemImage: "doc.on.doc") {
          UIPasteboard.general.string = server.origin.absoluteString
        }
        if servers.hasOfflineCopy(for: server) {
          Button("Clear offline copy", systemImage: "trash") {
            servers.clearOffline(for: server)
          }
        }
        Button(
          servers.offlineEnabled(for: server)
            ? "Stop saving offline copies" : "Save copies for offline reading",
          systemImage: "arrow.down.circle"
        ) { servers.setOffline(!servers.offlineEnabled(for: server), for: server) }
        Button("Forget server", systemImage: "trash", role: .destructive) { removal = server }
      }
      Divider().frame(height: 22)
      Button {
        removal = server
      } label: {
        Image(systemName: "ellipsis")
          .frame(width: 48, height: 48)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Forget \(server.name)")
    }
    .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))
  }

  private var connectionForm: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Server address").font(.headline)
      TextField("raiden.example.com", text: $address)
        .accessibilityLabel("Server address")
        .keyboardType(.URL)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .focused($editing)
        .submitLabel(.go)
        .onSubmit(connect)
        .onChange(of: address) { error = nil }
        .padding(15)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 14))
      if let error { Text(error).font(.callout).foregroundStyle(.red) }
      Button(action: connect) {
        Text("Connect").font(.headline)
          .frame(maxWidth: .infinity, minHeight: 50)
          .foregroundStyle(Color(uiColor: .systemBackground))
          .background(Color(uiColor: .label), in: .rect(cornerRadius: 14))
      }
      .disabled(address.isEmpty)
    }
  }

  private func connect() {
    guard let server = Server(address) else {
      error = "Enter an HTTPS server address without a path, login or query."
      return
    }
    editing = false
    selection = servers.remember(server)
    address = ""
  }
}
