import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { brand } from '@/config/brand';

export const alt = `${brand.name} — WhatsApp CRM`;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/**
 * Default social card for the marketing site (static, built once): the
 * logo mark and name, the tagline, the product areas and the domain, on
 * white with neutral type and one indigo accent.
 */
export default async function OpengraphImage() {
  const mark = await readFile(join(process.cwd(), 'public', brand.logo.mark));
  const markSrc = `data:image/png;base64,${mark.toString('base64')}`;

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '72px',
        background: '#ffffff',
        borderTop: '12px solid #4f46e5',
        fontFamily: 'sans-serif',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={markSrc} width={72} height={72} alt="" />
        <div style={{ display: 'flex', fontSize: 44, fontWeight: 600, color: '#09090b' }}>
          {brand.shortName}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div
          style={{
            fontSize: 64,
            fontWeight: 600,
            color: '#09090b',
            lineHeight: 1.1,
            letterSpacing: -1.5,
          }}
        >
          {brand.tagline}
        </div>
        <div style={{ fontSize: 30, color: '#52525b' }}>
          Shared inbox · Broadcasts · Automations · Chatbot flows · AI assistant
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 26, color: '#4f46e5', fontWeight: 600 }}>
        {brand.urls.marketing.replace('https://', '')}
      </div>
    </div>,
    size
  );
}
