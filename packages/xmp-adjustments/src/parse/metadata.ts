import type { PhotoMetadata, Rating } from '#types';
import {
  DC_NAMESPACE,
  parseFiniteNumber,
  readPropertyElement,
  readPropertyText,
  readRdfContainerItems,
  XMP_NAMESPACE,
} from '#xml/rdf';
import type { XmlElement } from '#xml/tags';

const RATINGS: readonly Rating[] = [1, 2, 3, 4, 5];

/** The rating and keywords in `descriptions`, or `undefined` if they have neither. */
export function parseMetadata(descriptions: readonly XmlElement[]): PhotoMetadata | undefined {
  const rating = parseRating(descriptions);
  const keywords = parseKeywords(descriptions);
  if (rating === undefined && keywords.length === 0) {
    return undefined;
  }
  return {
    ...(rating === undefined ? {} : { rating }),
    ...(keywords.length === 0 ? {} : { keywords }),
  };
}

/** The stars in `xmp:Rating`. Some apps write a fraction, such as "3.0", so it is rounded. */
function parseRating(descriptions: readonly XmlElement[]): Rating | undefined {
  const value = parseFiniteNumber(readPropertyText(descriptions, XMP_NAMESPACE, 'Rating'));
  return value === undefined ? undefined : RATINGS.find((stars) => stars === Math.round(value));
}

function parseKeywords(descriptions: readonly XmlElement[]): string[] {
  const items = readRdfContainerItems(readPropertyElement(descriptions, DC_NAMESPACE, 'subject'));
  return [...new Set(items.map((item) => item.text.trim()).filter((keyword) => keyword !== ''))];
}
