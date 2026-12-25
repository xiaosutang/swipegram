import UIKit
import WebKit

final class WebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private var webView: WKWebView!
    private var server: LocalWebServer?
    private var isOverlayOpen = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true

        let userContentController = WKUserContentController()
        let bootstrapScript = """
        window.__SWIPEGRAM_IOS__ = true;
        try { delete Navigator.prototype.serviceWorker; } catch (e) {}
        """
        userContentController.addUserScript(WKUserScript(
            source: bootstrapScript,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))
        userContentController.add(self, name: "swipegramStatus")
        configuration.userContentController = userContentController

        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        guard let webRoot = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true),
              FileManager.default.fileExists(atPath: webRoot.path) else {
            showErrorPage("找不到内置网页资源")
            return
        }

        do {
            let server = LocalWebServer(webRoot: webRoot) { [weak self] fileURL in
                self?.presentShareSheet(for: fileURL)
            }
            let port = try server.start()
            self.server = server
            guard let url = URL(string: "http://127.0.0.1:\(port)/") else {
                showErrorPage("无法打开本地地址")
                return
            }
            webView.load(URLRequest(url: url))
        } catch {
            showErrorPage("本地服务启动失败：\(error.localizedDescription)")
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return isOverlayOpen ? .lightContent : .default
    }

    override var prefersStatusBarHidden: Bool {
        return false
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "swipegramStatus" else { return }
        guard let value = message.body as? String else { return }
        let nextIsOverlayOpen = value == "light"
        if nextIsOverlayOpen != isOverlayOpen {
            isOverlayOpen = nextIsOverlayOpen
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if let host = url.host, host == "127.0.0.1" || host == "localhost" {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "http" || url.scheme == "https" {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            if let host = url.host, host == "127.0.0.1" || host == "localhost" {
                webView.load(navigationAction.request)
            } else if url.scheme == "http" || url.scheme == "https" {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        return nil
    }

    @available(iOS 15.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(origin.host == "127.0.0.1" ? .grant : .deny)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    private func presentShareSheet(for fileURL: URL) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let activityController = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            if let popover = activityController.popoverPresentationController {
                popover.sourceView = self.view
                popover.sourceRect = CGRect(
                    x: self.view.bounds.midX,
                    y: self.view.bounds.midY,
                    width: 0,
                    height: 0
                )
                popover.permittedArrowDirections = []
            }
            var topController: UIViewController = self
            while let presented = topController.presentedViewController {
                topController = presented
            }
            topController.present(activityController, animated: true)
        }
    }

    private func showErrorPage(_ message: String) {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="margin:0;background:#000;color:#fff;font-family:-apple-system;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px;">
        <div>\(message)</div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }
}
