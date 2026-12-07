/**
 * "Trusted by growing teams" strip — real customer logos.
 *
 * Files live in public/brand/customers/ (trimmed, resized to 160px tall,
 * WebP). Add a customer only with their permission; never invent names.
 */
export interface MarketingLogo {
  name: string;
  /** null renders a neutral placeholder tile. */
  src: string | null;
  placeholder: boolean;
  /**
   * Tile colour behind the logo, for logos drawn for a dark background
   * (e.g. white lettering on transparent). The others sit on a white tile.
   */
  background?: string;
}

const customer = (
  name: string,
  file: string,
  background?: string,
): MarketingLogo => ({
  name,
  src: `/brand/customers/${file}`,
  placeholder: false,
  ...(background ? { background } : {}),
});

export const LOGOS: MarketingLogo[] = [
  customer('Prexal DigiAI', 'prexal-digiai.webp'),
  customer('GoNex Labs', 'gonex-labs.webp'),
  customer('AK Sports Zone', 'ak-zone.webp', '#0d2a6e'),
  customer('Right Brains', 'right-brains.webp'),
  customer('Game On Solution', 'game-on-solution.webp'),
  customer('AIDA Digital Services', 'aida-digital-services.webp'),
  customer('One O One Turf', 'one-o-one-turf.webp'),
  customer('SPM Consultancy', 'spm-consultancy.webp'),
  customer('Sitara', 'sitara.webp'),
  customer('Grow Apex', 'grow-apex.webp'),
  customer('grapho', 'grapho.webp'),
  // White mark drawn for a black background. The company name isn't known
  // yet; replace this generic label once it is.
  customer('Customer logo', 'customer-a-mark.webp', '#000000'),
  customer('Ouncatalyst', 'ouncatalyst.webp'),
  // Cream lettering lifted off its dark poster: sits on the poster's own ground colour.
  customer('Paper Bark Media', 'paper-bark-media.webp', '#0a0c12'),
];
