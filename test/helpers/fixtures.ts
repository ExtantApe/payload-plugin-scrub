import { type ConfigField, type ScrubConfigInput, flagField, scrubCollection, scrubOverride, scrubTag } from '../../src/index.js'

// A made-up site: people who can be flagged, orders and notes that link them, an upload
// collection, a page builder and one global. Nothing here is real.

export const FLAG = flagField({ access: () => true, collection: 'people' }) as unknown as ConfigField

export const PERSON_FIELDS: ConfigField[] = [
  { name: 'name', type: 'text', custom: scrubTag('person-name') },
  { name: 'email', type: 'email' },
  { name: 'phone', type: 'text', custom: scrubTag('phone') },
  { name: 'postal', type: 'text', custom: scrubTag('postal-code') },
  { name: 'bio', type: 'textarea' },
  { name: 'birthYear', type: 'number', custom: scrubTag('label') },
  { name: 'isMinor', type: 'checkbox', custom: scrubTag('label') },
  { name: 'apiToken', type: 'text', custom: scrubTag('secret') },
  { name: 'home', type: 'point' },
  { name: 'dob', type: 'date', custom: scrubTag('birth-date') },
  { name: 'handle', type: 'text', unique: true, custom: scrubTag('free-text') },
  { name: 'avatar', type: 'upload', relationTo: 'media' },
  FLAG,
]

export function makeConfig(): ScrubConfigInput {
  return {
    collections: [
      { slug: 'people', auth: true, fields: PERSON_FIELDS },
      {
        slug: 'orders',
        custom: scrubCollection('no-personal-data', 'orders hold quantities and prices only'),
        fields: [
          { name: 'customer', type: 'relationship', relationTo: 'people' },
          {
            name: 'lines',
            type: 'array',
            fields: [
              { name: 'sku', type: 'text', custom: scrubTag('label') },
              { name: 'note', type: 'textarea' },
              { name: 'qty', type: 'number' },
            ],
          },
          { name: 'total', type: 'number' },
          { name: 'summary', type: 'richText' },
        ],
      },
      {
        slug: 'notes',
        fields: [
          { name: 'author', type: 'relationship', relationTo: 'people' },
          { name: 'reviewers', type: 'relationship', relationTo: ['people'], hasMany: true } as ConfigField,
          { name: 'body', type: 'textarea' },
        ],
      },
      { slug: 'media', upload: true, fields: [{ name: 'alt', type: 'textarea' }] },
      {
        slug: 'pages',
        fields: [
          { name: 'title', type: 'text', localized: true, custom: scrubTag('label') },
          {
            name: 'content',
            type: 'blocks',
            blocks: [
              { slug: 'hero', fields: [{ name: 'headline', type: 'text', custom: scrubTag('label') }] },
              { slug: 'quote', fields: [{ name: 'text', type: 'textarea' }] },
            ],
          },
          { name: 'seo', type: 'group', fields: [{ name: 'description', type: 'text', custom: scrubOverride('keep', 'a public summary') }] },
        ],
      },
    ],
    globals: [
      {
        slug: 'settings',
        fields: [
          { name: 'siteName', type: 'text', custom: scrubTag('label') },
          { name: 'contactEmail', type: 'email' },
        ],
      },
    ],
  }
}

export const SUBJECT = { orders: ['customer'], notes: ['author', 'reviewers'] }
