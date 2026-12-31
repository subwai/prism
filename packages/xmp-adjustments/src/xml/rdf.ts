import type { XmlElement } from '#xml/tags';

/** Namespace URI for RDF (Resource Description Framework), the container format XMP uses. */
const RDF_NAMESPACE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';

/** Namespace URI for Adobe Camera Raw settings (`crs:*`). */
export const CRS_NAMESPACE = 'http://ns.adobe.com/camera-raw-settings/1.0/';

/** Namespace URI for Adobe's basic properties (`xmp:*`), such as the rating. */
export const XMP_NAMESPACE = 'http://ns.adobe.com/xap/1.0/';

/** Namespace URI for Dublin Core (`dc:*`), which holds the keywords. */
export const DC_NAMESPACE = 'http://purl.org/dc/elements/1.1/';

/**
 * Collects every top-level `rdf:Description` element inside any `rdf:RDF` block.
 *
 * Real XMP packets often split properties across multiple sibling `rdf:Description`
 * elements, and some tools omit the outer `x:xmpmeta` wrapper.
 */
export function findRdfDescriptions(roots: readonly XmlElement[]): XmlElement[] {
  const descriptions: XmlElement[] = [];

  function visit(element: XmlElement): void {
    if (element.namespace === RDF_NAMESPACE && element.localName === 'RDF') {
      for (const child of element.children) {
        if (child.namespace === RDF_NAMESPACE && child.localName === 'Description') {
          descriptions.push(child);
        }
      }
      return;
    }

    if (element.namespace === RDF_NAMESPACE && element.localName === 'Description') {
      descriptions.push(element);
      return;
    }

    for (const child of element.children) {
      visit(child);
    }
  }

  for (const root of roots) {
    visit(root);
  }
  return descriptions;
}

/**
 * Unwraps an RDF list item (`rdf:li`) when its properties live on a nested `rdf:Description`
 * instead of directly on the `rdf:li` via `rdf:parseType="Resource"`.
 */
export function unwrapRdfResource(element: XmlElement): XmlElement {
  const nestedDescription = element.children.find(
    (child) => child.namespace === RDF_NAMESPACE && child.localName === 'Description',
  );
  return nestedDescription ?? element;
}

/**
 * Reads the string value of an RDF property from `resources`, checking both attribute form
 * and nested element form under `namespace`.
 */
export function readPropertyText(
  resources: readonly XmlElement[],
  namespace: string,
  localName: string,
): string | undefined {
  for (const resource of resources) {
    const attribute = resource.attributes.find(
      (candidate) => candidate.namespace === namespace && candidate.localName === localName,
    );
    if (attribute !== undefined) {
      const trimmed = attribute.value.trim();
      if (trimmed !== '') {
        return trimmed;
      }
    }

    const child = resource.children.find(
      (candidate) => candidate.namespace === namespace && candidate.localName === localName,
    );
    if (child !== undefined) {
      const trimmed = child.text.trim();
      if (trimmed !== '') {
        return trimmed;
      }
    }
  }
  return undefined;
}

/** Reads the first direct child element matching `(namespace, localName)` across `resources`. */
export function readPropertyElement(
  resources: readonly XmlElement[],
  namespace: string,
  localName: string,
): XmlElement | undefined {
  for (const resource of resources) {
    const child = resource.children.find(
      (candidate) => candidate.namespace === namespace && candidate.localName === localName,
    );
    if (child !== undefined) {
      return child;
    }
  }
  return undefined;
}

/** Reads `rdf:li` items from an `rdf:Seq`, `rdf:Bag`, or `rdf:Alt` container inside `element`. */
export function readRdfContainerItems(element: XmlElement | undefined): XmlElement[] {
  if (element === undefined) {
    return [];
  }
  const container = element.children.find(
    (child) =>
      child.namespace === RDF_NAMESPACE &&
      (child.localName === 'Seq' || child.localName === 'Bag' || child.localName === 'Alt'),
  );
  if (container === undefined) {
    return [];
  }
  return container.children.filter(
    (child) => child.namespace === RDF_NAMESPACE && child.localName === 'li',
  );
}

/** Reads a CRS property as trimmed text across `descriptions`. */
export function readCrsText(
  descriptions: readonly XmlElement[],
  localName: string,
): string | undefined {
  return readPropertyText(descriptions, CRS_NAMESPACE, localName);
}

/** Reads a CRS property as a finite number across `descriptions`. */
export function readCrsNumber(
  descriptions: readonly XmlElement[],
  localName: string,
): number | undefined {
  return parseFiniteNumber(readCrsText(descriptions, localName));
}

/** Reads a CRS property as a boolean (`"True"`/`"False"`/`"1"`/`"0"`) across `descriptions`. */
export function readCrsBoolean(
  descriptions: readonly XmlElement[],
  localName: string,
): boolean | undefined {
  const raw = readCrsText(descriptions, localName)?.toLowerCase();
  if (raw === 'true' || raw === '1') {
    return true;
  }
  if (raw === 'false' || raw === '0') {
    return false;
  }
  return undefined;
}

/** Parses a numeric string into a finite number, or returns `undefined`. */
export function parseFiniteNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Converts `-0` to `0` so serialized JSON and hashes are always canonical. */
export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Rounds away the noise of decimal math, such as 0.07 * 100 = 7.000000000000001, so equal settings
 * always serialize and hash the same.
 */
export function roundToMillionths(value: number): number {
  return normalizeZero(Math.round(value * 1_000_000) / 1_000_000);
}

/** Returns `true` when `value` is a finite non-zero number. */
export function isNonZeroFinite(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value !== 0;
}
