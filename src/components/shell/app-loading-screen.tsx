import Logo from "@/components/logo.tsx";

export default function AppLoadingScreen() {
  return (
    <main
      aria-busy="true"
      className="relative grid min-h-dvh place-items-center overflow-hidden bg-background px-6 py-12"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute -top-32 left-1/2 size-[28rem] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />
        <div className="absolute -right-36 bottom-[-8rem] size-[24rem] rounded-full bg-accent/10 blur-3xl" />
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,color-mix(in_oklch,var(--background)_20%,transparent),var(--background)_72%)]" />
      </div>

      <section
        role="status"
        aria-label="Preparing MediaDock"
        className="relative flex w-full max-w-sm flex-col items-center rounded-3xl border border-border/70 bg-card/65 px-8 py-10 text-center shadow-2xl shadow-primary/5 backdrop-blur-xl"
      >
        <div className="relative mb-8 grid size-24 place-items-center">
          <span className="absolute inset-0 rounded-full border border-primary/15" />
          <span className="absolute inset-1 rounded-full border-2 border-transparent border-t-primary/80 animate-spin" />
          <span className="absolute inset-3 rounded-full border border-accent/30 animate-pulse" />
          <div className="relative grid size-14 place-items-center rounded-2xl bg-background shadow-lg shadow-primary/15 ring-1 ring-border/70">
            <Logo compact className="scale-125" />
          </div>
        </div>

        <Logo className="mb-5" />
        <h1 className="font-display text-xl font-semibold tracking-tight">
          Getting your workspace ready
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Preparing your library and preferences
        </p>
        <div
          aria-hidden="true"
          className="mt-7 h-1 w-40 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-primary/40 via-primary to-accent" />
        </div>
        <span className="sr-only">Please wait</span>
      </section>
    </main>
  );
}
