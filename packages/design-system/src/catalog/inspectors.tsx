import { Section } from '#catalog/section';
import {
  FilterField,
  IconButton,
  Inspector,
  InspectorSection,
  Property,
  PropertyList,
} from '#index';
import { Copy } from 'lucide-react';
import { useState } from 'react';

export function Inspectors() {
  const [filter, setFilter] = useState('');
  return (
    <Section title="Inspector">
      <div className="rounded-card inset-ring-edge flex h-96 w-fit overflow-hidden inset-ring">
        <div className="bg-fill w-48" />
        <Inspector
          label="Example inspector"
          title="IMG_0001.JPG"
          accessory={
            <IconButton label="Copy">
              <Copy />
            </IconButton>
          }
        >
          <InspectorSection title="Summary">
            <PropertyList>
              <Property name="Taken">12 Jun 2024, 21:14</Property>
              <Property name="Camera">Canon EOS R5</Property>
              <Property name="Keywords">Iceland, Waterfall, Long exposure at dusk</Property>
            </PropertyList>
          </InspectorSection>
          <InspectorSection title="Everything in the file">
            <FilterField label="Filter fields" value={filter} onChange={setFilter} />
          </InspectorSection>
          <InspectorSection title="ExifIFD">
            <PropertyList>
              <Property name="Exposure Time">1/250</Property>
              <Property name="F Number">2.8</Property>
            </PropertyList>
          </InspectorSection>
        </Inspector>
      </div>
    </Section>
  );
}
