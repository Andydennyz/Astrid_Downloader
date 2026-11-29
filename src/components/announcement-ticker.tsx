import { ChevronDown } from "lucide-react";

const announcement =
  "MEDIADOCK IS BACK ONLINE! I'm happy to announce that MediaDock services have been successfully restored, and the platform is back online. I sincerely apologize for the temporary interruption and any inconvenience it may have caused. Thank you for your patience, understanding, and continued support while I worked to restore the service. A small update regarding YouTube downloads: Some YouTube requests are currently experiencing restrictions due to limitations affecting our hosting environment. I'm aware of this issue and actively working on a solution to restore reliable YouTube functionality as soon as possible. Other MediaDock services are available, and I appreciate your patience as I continue improving the platform. Thank you for being part of the MediaDock journey. Your continued support means a lot! Built and maintained by Dev AndyDennis.";

function TickerMessage() {
  return (
    <span className="announcement-message">
      <strong>MEDIADOCK IS BACK ONLINE!</strong>
      <span>{announcement.slice("MEDIADOCK IS BACK ONLINE! ".length)}</span>
    </span>
  );
}

export default function AnnouncementTicker() {
  return (
    <section
      aria-label="MediaDock service update"
      className="relative flex min-h-11 items-center gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-3 text-emerald-950 dark:text-emerald-100"
    >
      <div className="announcement-marquee min-w-0 flex-1" aria-hidden="true">
        <div className="announcement-track">
          <TickerMessage />
          <TickerMessage />
        </div>
      </div>
      <details className="group relative z-10 shrink-0">
        <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-500/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:text-emerald-200 dark:focus-visible:outline-emerald-300 [&::-webkit-details-marker]:hidden">
          Read full update
          <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
        </summary>
        <div className="absolute right-0 top-[calc(100%+0.625rem)] max-h-[min(70vh,36rem)] w-[min(34rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-popover p-5 text-sm leading-6 text-popover-foreground shadow-xl">
          <h2 className="mb-3 text-base font-bold text-foreground">
            🎉 MEDIADOCK IS BACK ONLINE!
          </h2>
          <p className="mb-3">
            I'm happy to announce that MediaDock services have been
            successfully restored, and the platform is back online!
          </p>
          <p className="mb-3">
            First, I sincerely apologize for the temporary interruption and any
            inconvenience it may have caused. Thank you for your patience,
            understanding, and continued support while I worked to restore the
            service.
          </p>
          <h3 className="mb-1 font-semibold text-foreground">
            A small update regarding YouTube downloads:
          </h3>
          <p className="mb-3">
            Some YouTube requests are currently experiencing restrictions due
            to limitations affecting our hosting environment. I'm aware of this
            issue and actively working on a solution to restore reliable
            YouTube functionality as soon as possible.
          </p>
          <p className="mb-3">
            Other MediaDock services are available, and I appreciate your
            patience as I continue improving the platform.
          </p>
          <p className="mb-3">
            Thank you for being part of the MediaDock journey. Your continued
            support means a lot!
          </p>
          <p className="font-semibold text-foreground">
            Built and maintained by Dev AndyDennis.
          </p>
        </div>
      </details>
    </section>
  );
}