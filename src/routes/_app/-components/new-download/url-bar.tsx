import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { motion } from "motion/react";
import { AlertCircle, CheckCircle2, ClipboardPaste, Link2, ScanSearch, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";
import { PLATFORM_LABEL } from "@/lib/format.ts";
import { cn } from "@/lib/utils.ts";
import { getServices } from "@/services/index.ts";
import type { Platform } from "@/services/types.ts";
import { extractSharedMediaUrl } from "@/services/shared-media-link.ts";
import { SAMPLE_LINKS } from "../../-lib/new-download.ts";

type UrlBarProps = {
  url: string;
  onUrlChange: (url: string) => void;
  onAnalyze: (url: string) => void;
  onClear: () => void;
  analyzing: boolean;
  hasSharedUrl?: boolean;
};

const LAST_AUTO_PASTED_URL_KEY = "mediadock:last-auto-pasted-url";
const SUPPORTED_PLATFORMS: Exclude<Platform, "other">[] = [
  "youtube",
  "vimeo",
  "soundcloud",
  "twitch",
  "bandcamp",
  "facebook",
  "instagram",
  "pinterest",
  "tiktok",
  "x",
  "reddit",
  "dailymotion",
];
const PLATFORM_MARK: Record<Exclude<Platform, "other">, string> = {
  youtube: "▶",
  vimeo: "v",
  soundcloud: "≋",
  twitch: "▣",
  bandcamp: "b",
  facebook: "f",
  instagram: "◎",
  pinterest: "P",
  tiktok: "♪",
  x: "𝕏",
  reddit: "●",
  dailymotion: "D",
};
const PLATFORM_COLOR: Record<Exclude<Platform, "other">, string> = {
  youtube: "bg-[#ff0033] text-white",
  vimeo: "bg-[#1ab7ea] text-white",
  soundcloud: "bg-[#ff5500] text-white",
  twitch: "bg-[#9146ff] text-white",
  bandcamp: "bg-[#1da0c3] text-white",
  facebook: "bg-[#0866ff] text-white",
  instagram: "bg-gradient-to-br from-[#833ab4] via-[#e1306c] to-[#f77737] text-white",
  pinterest: "bg-[#bd081c] text-white",
  tiktok: "bg-[#111111] text-white",
  x: "bg-[#111111] text-white",
  reddit: "bg-[#ff4500] text-white",
  dailymotion: "bg-[#0066dc] text-white",
};

function canAutoDetectClipboard() {
  return Capacitor.getPlatform() !== "android";
}

function getLastAutoPastedUrl() {
  try {
    return window.sessionStorage.getItem(LAST_AUTO_PASTED_URL_KEY);
  } catch {
    return null;
  }
}

function rememberAutoPastedUrl(url: string) {
  try {
    window.sessionStorage.setItem(LAST_AUTO_PASTED_URL_KEY, url);
  } catch {
    // Session storage is optional; the component ref still prevents duplicate focus events.
  }
}

/** The large link field with paste, clear, analyze and live validation. */
export default function UrlBar({
  url,
  onUrlChange,
  onAnalyze,
  onClear,
  analyzing,
  hasSharedUrl = false,
}: UrlBarProps) {
  const [touched, setTouched] = useState(false);
  const lastDetectedUrl = useRef<string | null>(null);
  const receivedSharedUrl = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const validation = getServices().media.validateUrl(url);
  const showError = touched && !validation.valid && url.trim().length > 0;
  const showValid = validation.valid && !analyzing;

  const submit = useCallback((value: string) => {
    setTouched(true);
    if (!getServices().media.validateUrl(value).valid) return;
    onAnalyze(value);
  }, [onAnalyze]);

  useEffect(() => {
    if (hasSharedUrl) receivedSharedUrl.current = true;
  }, [hasSharedUrl]);

  const detectFromClipboard = useCallback(async () => {
    if (
      !canAutoDetectClipboard() ||
      hasSharedUrl ||
      receivedSharedUrl.current ||
      analyzing ||
      typeof window === "undefined"
    ) return;

    try {
      const detected = await getServices().clipboard.readSupportedUrl();
      if (
        hasSharedUrl ||
        receivedSharedUrl.current ||
        !detected ||
        detected === lastDetectedUrl.current ||
        detected === getLastAutoPastedUrl() ||
        detected === url
      ) return;
      lastDetectedUrl.current = detected;
      rememberAutoPastedUrl(detected);
      onUrlChange(detected);
      toast.info("Clipboard URL detected", { description: "Analyzing the media link…" });
      submit(detected);
    } catch {
      // Graceful fallback: unsupported or blocked clipboard access should not disrupt the workflow.
    }
  }, [analyzing, hasSharedUrl, onUrlChange, submit, url]);

  const paste = async () => {
    try {
      const text = (await getServices().clipboard.readText()).trim();
      if (!text) {
        toast.info("Your clipboard is empty");
        return;
      }
      const services = getServices();
      const value =
        extractSharedMediaUrl(text, (candidate) =>
          services.media.validateUrl(candidate).valid,
        ) ?? text;
      lastDetectedUrl.current = value;
      onUrlChange(value);
      submit(value);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Clipboard access was blocked";
      inputRef.current?.focus();
      toast.info(message, {
        description: "Use your device’s Paste command in the focused link field.",
      });
    }
  };

  useEffect(() => {
    if (
      !canAutoDetectClipboard() ||
      hasSharedUrl ||
      receivedSharedUrl.current
    ) return undefined;

    const initialDetection = window.setTimeout(() => {
      void detectFromClipboard();
    }, 0);
    const handleFocus = () => {
      void detectFromClipboard();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void detectFromClipboard();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.clearTimeout(initialDetection);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [hasSharedUrl, detectFromClipboard]);

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit(url);
      }}
      className="flex flex-col gap-3"
    >
      <div
        className={cn(
          "group relative flex flex-col gap-2 rounded-2xl border bg-card/80 p-2 shadow-[0_1px_0_0_inset] shadow-white/[0.04] backdrop-blur-sm transition-[border-color,box-shadow] sm:flex-row sm:items-center",
          "focus-within:border-primary/60 focus-within:ring-4 focus-within:ring-primary/15",
          showError && "border-destructive/60 focus-within:border-destructive/60 focus-within:ring-destructive/15",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 pl-3">
          <span
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary transition-colors",
              showError && "bg-destructive/12 text-destructive",
              showValid && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
            )}
          >
            {showError ? <AlertCircle className="size-4" /> : showValid ? <CheckCircle2 className="size-4" /> : <Link2 className="size-4" />}
          </span>
          <input
            ref={inputRef}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={url}
            disabled={analyzing}
            onChange={(e) => onUrlChange(e.target.value)}
            onBlur={() => setTouched(url.trim().length > 0)}
            placeholder="Paste a video or audio link, e.g. https://youtube.com/watch?v=…"
            aria-label="Media link"
            aria-invalid={showError}
            className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
          />
          {url && !analyzing && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Clear link"
              onClick={() => {
                setTouched(false);
                lastDetectedUrl.current = null;
                onClear();
              }}
            >
              <X />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="secondary" className="h-11 flex-1 gap-2 px-4 sm:flex-none" onClick={() => void paste()} disabled={analyzing}>
            <ClipboardPaste />
            Paste
          </Button>
          <Button type="submit" className="h-11 flex-1 gap-2 px-5 sm:flex-none" disabled={analyzing || !url.trim()}>
            {analyzing ? <Spinner /> : <ScanSearch />}
            {analyzing ? "Analyzing…" : "Analyze"}
          </Button>
        </div>
      </div>

      <div
        role="group"
        aria-label="Supported media sites"
        className="space-y-2 px-1"
      >
        <p className="text-xs font-medium text-muted-foreground">
          Analyze links from
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-2">
          {SUPPORTED_PLATFORMS.map((platform) => (
            <li
              key={platform}
              title={PLATFORM_LABEL[platform]}
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-5 place-items-center rounded-md text-[11px] font-bold leading-none",
                  PLATFORM_COLOR[platform],
                )}
              >
                {PLATFORM_MARK[platform]}
              </span>
              {PLATFORM_LABEL[platform]}
            </li>
          ))}
        </ul>
        <p className="text-[11px] text-muted-foreground/80">
          Availability depends on the link being public and supported by the
          source site.
        </p>
      </div>

      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 text-[13px]">
        {showError && !validation.valid ? (
          <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="text-destructive">
            {validation.reason}
          </motion.p>
        ) : validation.valid ? (
          <p className="text-muted-foreground">
            Detected <span className="font-medium text-foreground">{PLATFORM_LABEL[validation.platform]}</span> link
            {validation.platform === "other" && " (generic site support)"}
          </p>
        ) : (
          <p className="text-muted-foreground">Press Enter to analyze. Links without https:// work too.</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Try:</span>
          {SAMPLE_LINKS.map((sample) => (
            <button
              key={sample.url}
              type="button"
              disabled={analyzing}
              onClick={() => {
                onUrlChange(sample.url);
                submit(sample.url);
              }}
              className="cursor-pointer rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sample.label}
            </button>
          ))}
        </div>
      </div>
    </form>
  );
}
