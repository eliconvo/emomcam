import { Button } from "@/components/ui/button";
import { usePWAInstall } from "@/hooks/usePWAInstall";
import { Download, Share, X } from "lucide-react";
import { useState } from "react";

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="pwa-install-button"
        onClick={() => void install()}
      >
        <Download size={14} aria-hidden="true" />
        <span>Install app</span>
      </Button>
    );
  }

  if (isIOS) {
    return (
      <>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="pwa-install-button"
          onClick={() => setShowIOSGuide(true)}
        >
          <Share size={14} aria-hidden="true" />
          <span>Add to Home</span>
        </Button>

        {showIOSGuide && (
          <div
            className="pwa-ios-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label="Install app"
          >
            <div className="pwa-ios-sheet">
              <div className="pwa-ios-header">
                <h3>Install emomcam</h3>
                <button
                  type="button"
                  className="pwa-ios-close"
                  aria-label="Close"
                  onClick={() => setShowIOSGuide(false)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <p>
                Tap <strong>Share</strong> in Safari, then choose{" "}
                <strong>Add to Home Screen</strong>.
              </p>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
