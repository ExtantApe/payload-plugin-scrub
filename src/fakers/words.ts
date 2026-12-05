// Made-up word lists for the fakers. None of these is a list of real people.

export const FIRST_NAMES = [
  'Alder', 'Briar', 'Cedar', 'Dune', 'Ember', 'Fern', 'Glen', 'Hazel', 'Iris', 'Juniper',
  'Kestrel', 'Linden', 'Marlow', 'Nettle', 'Orrin', 'Pippa', 'Quill', 'Rowan', 'Sorrel', 'Tamsin',
  'Umber', 'Vesper', 'Wren', 'Yarrow', 'Zephyr', 'Aspen', 'Bram', 'Clover', 'Dell', 'Elm',
  'Flint', 'Gale', 'Heath', 'Indigo', 'Jasper', 'Kit', 'Lark', 'Moss', 'Nell', 'Oakley',
] as const

export const LAST_NAMES = [
  'Ashby', 'Barrow', 'Calloway', 'Dunmore', 'Eastwick', 'Fairweather', 'Garrow', 'Hollis', 'Ironside', 'Kettering',
  'Lockhart', 'Merriweather', 'Northcott', 'Oakhurst', 'Pemberton', 'Quarrington', 'Ravenscroft', 'Sutcliffe', 'Thorne', 'Underhill',
  'Vance', 'Whitlock', 'Yardley', 'Ainsley', 'Birchall', 'Cobbett', 'Draycott', 'Elmsworth', 'Foxley', 'Gilmore',
  'Hartwell', 'Ingram', 'Jessop', 'Kinsley', 'Larkin', 'Marsden', 'Netherby', 'Ormsby', 'Prescott', 'Radcliffe',
] as const

export const ORG_WORDS = [
  'Amber', 'Basalt', 'Cobalt', 'Delta', 'Estuary', 'Fjord', 'Granite', 'Harbor', 'Isle', 'Juniper',
  'Keystone', 'Lagoon', 'Meridian', 'Nimbus', 'Orchard', 'Pinnacle', 'Quartz', 'Ridge', 'Summit', 'Tundra',
] as const

export const ORG_SUFFIXES = ['Labs', 'Group', 'Works', 'Partners', 'Institute', 'Collective', 'Studio', 'Co-op'] as const

export const STREET_WORDS = [
  'Maple', 'Cedar', 'Willow', 'Birch', 'Aspen', 'Hawthorn', 'Alder', 'Spruce', 'Chestnut', 'Hickory',
  'Mill', 'Ridge', 'Lake', 'Hill', 'River', 'Meadow', 'Orchard', 'Station', 'Church', 'Garden',
] as const

export const STREET_SUFFIXES = ['Street', 'Avenue', 'Road', 'Lane', 'Drive', 'Court', 'Way', 'Place'] as const

/** Made-up town names, for the `made-up` city setting. Checked only against the real-city list below, not against a full place list, so one may match a small real place. */
export const MADE_UP_CITIES = [
  'Fernmoor', 'Larkhaven', 'Thistlewick', 'Ambergate', 'Greenhollow', 'Highmoor', 'Pinecrest Hollow', 'Stonebridge Falls',
  'Quillfield', 'Wrenmouth', 'Ashford Green', 'Copperwood', 'Marrowdale', 'Elderbrook', 'Foxglen Heights', 'Tansyville',
] as const

/** Real US city names, for the default `real` city setting. A fake address can match a real place by chance. */
export const REAL_CITIES = [
  'Albany', 'Albuquerque', 'Atlanta', 'Austin', 'Baltimore', 'Boise', 'Boston', 'Buffalo', 'Charlotte', 'Chicago',
  'Cincinnati', 'Cleveland', 'Columbus', 'Dallas', 'Denver', 'Des Moines', 'Detroit', 'El Paso', 'Fresno', 'Honolulu',
  'Houston', 'Indianapolis', 'Jacksonville', 'Kansas City', 'Las Vegas', 'Louisville', 'Madison', 'Memphis', 'Miami',
  'Milwaukee', 'Minneapolis', 'Nashville', 'New Orleans', 'Oklahoma City', 'Omaha', 'Orlando', 'Philadelphia', 'Phoenix',
  'Pittsburgh', 'Portland', 'Providence', 'Raleigh', 'Richmond', 'Sacramento', 'Salt Lake City', 'San Antonio', 'San Diego',
  'Seattle', 'Spokane', 'St. Louis', 'Tampa', 'Tucson', 'Tulsa', 'Wichita',
] as const
