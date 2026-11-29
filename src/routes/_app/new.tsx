import { useEffect, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { RotateCcw, ShieldAlert } from "lucide-react";
import { z } from "zod";
import { PageContainer } from "@/components/layout.tsx";
import DataLoadError from "@/components/data-load-error.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  ErrorState,
  ErrorStateContent,
  ErrorStateDescription,
  ErrorStateHeader,
  ErrorStateMedia,
  ErrorStateTitle,
} from "@/components/ui/error-state.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useAuth } from "@/hooks/use-auth.ts";
import { useSettings } from "@/hooks/use-media-data.ts";
import AnalyzingState from "./-components/new-download/analyzing-state.tsx";
import DownloadComposer from "./-components/new-download/download-composer.tsx";
import IdleState from "./-components/new-download/idle-state.tsx";
import UrlBar from "./-components/new-download/url-bar.tsx";
import { useAnalyzer } from "./-hooks/use-analyzer.ts";

export const Route = createFileRoute("/_app/new")({
  validateSearch: z.object({
    url: z.string().optional().catch(undefined),
  }),
  head: () => ({ meta: [{ title: "New Download · MediaDock" }] }),
  component: NewDownloadPage,
});

function NewDownloadPage() {
  const search = Route.useSearch();
  const [url, setUrl] = useState(search.url ?? "");
  const { state, analyze, reset } = useAnalyzer();
  const { user } = useAuth();
  const settingsQuery = useSettings();
  const settings = settingsQuery.data;
  const lastAutoAnalyzedUrl = useRef<string | null>(null);
  const navigate = useNavigate();

  // Analyze each newly shared or linked URL, including while this route is open.
  useEffect(() => {
    if (!search.url || lastAutoAnalyzedUrl.current === search.url) return;
    lastAutoAnalyzedUrl.current = search.url;
    setUrl(search.url);
    reset();
    void analyze(search.url);
  }, [analyze, reset, search.url]);

  const clear = () => {
    setUrl("");
    reset();
    void navigate({ to: "/new", search: {}, replace: true });
  };

  return (
    <PageContainer className="flex max-w-[1240px] flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="font-display text-2xl font-semibold tracking-tight text-balance">
          What would you like to download?
        </h2>
        <p className="text-sm text-muted-foreground">
          {user
            ? "Paste a public link supported by yt-dlp. MediaDock sign-in does not bypass platform logins, cookies, or DRM."
            : "No sign-in needed for YouTube, Vimeo, SoundCloud, Twitch, Bandcamp, Facebook, Instagram, Pinterest, TikTok, X, Reddit, and Dailymotion. Sign in for other supported sites."}
        </p>
      </div>

      <UrlBar
        url={url}
        onUrlChange={(next) => {
          setUrl(next);
          if (state.status === "error") reset();
        }}
        onAnalyze={(next) => void analyze(next)}
        onClear={clear}
        analyzing={state.status === "analyzing"}
        hasSharedUrl={Boolean(search.url)}
      />

      {state.status === "idle" && <IdleState />}
      {state.status === "analyzing" && <AnalyzingState url={state.url} />}
      {state.status === "error" && (
        <ErrorState className="border-destructive/30 bg-destructive/[0.03]">
          <ErrorStateHeader>
            <ErrorStateMedia variant="icon">
              <ShieldAlert />
            </ErrorStateMedia>
            <ErrorStateTitle>We couldn't analyze this link</ErrorStateTitle>
            <ErrorStateDescription>{state.message}</ErrorStateDescription>
          </ErrorStateHeader>
          <ErrorStateContent className="flex-row justify-center">
            <Button className="gap-2" onClick={() => void analyze(state.url)}>
              <RotateCcw />
              Try again
            </Button>
            {state.requiresAuthentication && (
              <Link
                to="/auth/sign-in"
                className="inline-flex items-center rounded-md px-3 text-sm font-medium text-foreground underline-offset-4 hover:underline"
              >
                Sign in
              </Link>
            )}
            <Button variant="ghost" onClick={clear}>
              Use another link
            </Button>
          </ErrorStateContent>
        </ErrorState>
      )}
      {state.status === "ready" &&
        (settingsQuery.isError ? (
          <DataLoadError
            error={settingsQuery.error}
            onRetry={() => void settingsQuery.refetch()}
          />
        ) : settings ? (
          <DownloadComposer
            key={state.info.id}
            info={state.info}
            settings={settings}
            onDone={clear}
          />
        ) : (
          <Skeleton className="h-96 rounded-2xl" />
        ))}
    </PageContainer>
  );
}
