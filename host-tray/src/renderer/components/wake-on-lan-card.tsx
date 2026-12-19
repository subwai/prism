import { Property, PropertyList } from '@prism/design-system';
import { Power } from 'lucide-react';

/** Displays the host's detected LAN MAC address and plain-English Wake-on-LAN setup guidance. */
export function WakeOnLanCard({ lanMacAddress }: { lanMacAddress: string | null }) {
  return (
    <section
      aria-label="Wake-on-LAN"
      className="border-separator bg-fill rounded-card flex flex-col gap-2.5 border p-3.5"
    >
      <div className="flex items-center gap-2">
        <Power size={15} className="text-label-secondary" />
        <h2 className="eyebrow">Wake-on-LAN</h2>
      </div>
      <PropertyList>
        <Property name="Detected LAN MAC">
          <span className="font-mono select-text">{lanMacAddress ?? 'Not detected'}</span>
        </Property>
      </PropertyList>
      <p className="text-label-secondary text-xs leading-relaxed">
        Prism desktop apps learn this MAC address automatically and can wake this computer over a
        wired Ethernet connection when it is asleep.
      </p>
      <ul className="text-label-tertiary list-disc space-y-1 pl-4 text-xs leading-relaxed">
        <li>
          <strong className="text-label-secondary font-medium">Windows:</strong> Enable{' '}
          <strong className="text-label-secondary font-medium">Wake on Magic Packet</strong> in your
          BIOS/UEFI settings and in Network Adapter Power Management.
        </li>
        <li>
          <strong className="text-label-secondary font-medium">macOS:</strong> Enable{' '}
          <strong className="text-label-secondary font-medium">Wake for network access</strong> in
          System Settings → Energy.
        </li>
      </ul>
    </section>
  );
}
