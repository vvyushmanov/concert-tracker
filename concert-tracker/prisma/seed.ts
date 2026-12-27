import { PrismaClient } from '@prisma/client'
import { ensureInitialAdmin } from '../lib/initialAdmin'
import { askForPhotosAgain } from '../lib/spotify/photos'

const prisma = new PrismaClient()

// Country code to name mapping (common countries)
const COUNTRY_CODE_TO_NAME: Record<string, string> = {
  'tr': 'Turkey',
  'fr': 'France',
  'de': 'Germany',
  'us': 'United States',
  'gb': 'United Kingdom',
  'es': 'Spain',
  'it': 'Italy',
  'nl': 'Netherlands',
  'be': 'Belgium',
  'ch': 'Switzerland',
  'at': 'Austria',
  'pl': 'Poland',
  'cz': 'Czech Republic',
  'se': 'Sweden',
  'no': 'Norway',
  'dk': 'Denmark',
  'fi': 'Finland',
  'pt': 'Portugal',
  'gr': 'Greece',
  'hu': 'Hungary',
  'ro': 'Romania',
  'bg': 'Bulgaria',
  'hr': 'Croatia',
  'rs': 'Serbia',
  'si': 'Slovenia',
  'sk': 'Slovakia',
  'ie': 'Ireland',
  'lu': 'Luxembourg',
  'ca': 'Canada',
  'mx': 'Mexico',
  'br': 'Brazil',
  'ar': 'Argentina',
  'cl': 'Chile',
  'au': 'Australia',
  'nz': 'New Zealand',
  'jp': 'Japan',
  'kr': 'South Korea',
  'cn': 'China',
  'in': 'India',
  'ru': 'Russia',
  'ua': 'Ukraine',
  'il': 'Israel',
  'za': 'South Africa',
  'ge': 'Georgia',
}

async function main() {
  console.log('🌱 Running database seed...')

  // 1. The first admin (password from ADMIN_INITIAL_PASSWORD, or random and printed once)
  await ensureInitialAdmin(prisma, process.env)

  // 2. The first countries of an empty database, from COUNTRY_CODES; read nowhere else
  const countryCount = await prisma.country.count()

  if (countryCount === 0) {
    console.log('📝 No countries found. Seeding from COUNTRY_CODES...')

    // Get country codes from env var (comma-separated or JSON array)
    const countryCodes = process.env.COUNTRY_CODES || 'tr,fr,de'
    let codes: string[] = []

    try {
      // Try parsing as JSON array first
      codes = JSON.parse(countryCodes)
    } catch {
      // Fall back to comma-separated
      codes = countryCodes.split(',').map(c => c.trim().toLowerCase())
    }

    const now = Math.floor(Date.now() / 1000)
    let created = 0

    for (const code of codes) {
      const countryName = COUNTRY_CODE_TO_NAME[code] || code.toUpperCase()

      try {
        await prisma.country.create({
          data: {
            name: countryName,
            code: code.toLowerCase(),
            createdAt: now,
            updatedAt: now
          }
        })
        created++
        console.log(`   ✓ Added ${countryName} (${code})`)
      } catch (error: any) {
        // Skip if country already exists (shouldn't happen, but defensive)
        if (error.code === 'P2002') {
          console.log(`   ⊘ ${countryName} (${code}) already exists`)
        } else {
          console.error(`   ✗ Failed to add ${code}: ${error.message}`)
        }
      }
    }

    console.log(`✅ Created ${created} countries from COUNTRY_CODES`)
  } else {
    console.log(`✅ Countries already exist (${countryCount} found). Skipping creation.`)
  }

  // 3. Seed global settings from env vars (if defined and not already in DB)
  console.log('\n📝 Checking global settings...')
  const now = Math.floor(Date.now() / 1000)

  const settingsToSeed = [
    { key: 'FANART_API_KEY', envVar: process.env.FANART_API_KEY, valueType: 'string', description: 'Fanart.tv API key for fetching artist images' },
    { key: 'TRAVELPAYOUTS_TOKEN', envVar: process.env.TRAVELPAYOUTS_TOKEN, valueType: 'string', description: 'Travelpayouts token for flight prices from Aviasales' },
    { key: 'IGNAV_API_KEY', envVar: process.env.IGNAV_API_KEY, valueType: 'string', description: 'Ignav API key for live flight prices' },
    { key: 'SPOTIFY_CLIENT_ID', envVar: process.env.SPOTIFY_CLIENT_ID, valueType: 'string', description: 'Client ID of the Spotify app' },
    { key: 'SPOTIFY_CLIENT_SECRET', envVar: process.env.SPOTIFY_CLIENT_SECRET, valueType: 'string', description: 'Client secret of the Spotify app' },
    { key: 'GOOGLE_CLIENT_ID', envVar: process.env.GOOGLE_CLIENT_ID, valueType: 'string', description: 'Client ID of the Google app' },
    { key: 'GOOGLE_CLIENT_SECRET', envVar: process.env.GOOGLE_CLIENT_SECRET, valueType: 'string', description: 'Client secret of the Google app' },
    { key: 'SETLISTFM_API_KEY', envVar: process.env.SETLISTFM_API_KEY, valueType: 'string', description: 'setlist.fm API key for the songs to expect' },
    { key: 'TRANSITOUS_CONTACT', envVar: process.env.TRANSITOUS_CONTACT, valueType: 'string', description: 'Where Transitous reaches whoever runs this server' },
    { key: 'CONCERT_SEARCH_KEY', envVar: process.env.CONCERT_SEARCH_KEY, valueType: 'string', description: 'Claude API key for the concert search' },
  ]

  // Its row is the lock of what the concert search may spend (lib/concertSearch/budget.ts): it is there before anybody saves it
  await prisma.setting.upsert({
    where: { key: 'CONCERT_SEARCH' }, update: {},
    create: { key: 'CONCERT_SEARCH', value: 'off', valueType: 'string', description: 'The concert search: off, keep (only counted) or store', createdAt: now, updatedAt: now },
  })

  let seededSettings = 0

  for (const { key, envVar, valueType, description } of settingsToSeed) {
    // Only seed if env var is defined and not empty
    if (!envVar || envVar.trim() === '') {
      console.log(`   ⊘ ${key}: Not set in environment, skipping`)
      continue
    }

    // Check if setting already exists in DB
    const existing = await prisma.setting.findUnique({ where: { key } })

    if (!existing || existing.value === '' || existing.value === null) {
      // Create or update setting with env value
      await prisma.setting.upsert({
        where: { key },
        update: { value: envVar, valueType, updatedAt: now },
        create: { key, value: envVar, valueType, description, createdAt: now, updatedAt: now }
      })
      seededSettings++
      if (key.startsWith('SPOTIFY_')) await askForPhotosAgain(prisma)
      console.log(`   ✓ ${key}: Seeded from environment`)
    } else {
      console.log(`   ⊘ ${key}: Already set in database`)
    }
  }

  if (seededSettings > 0) {
    console.log(`✅ Seeded ${seededSettings} global settings from environment variables`)
  } else {
    console.log(`✅ All global settings already configured or not set in environment`)
  }
}

main()
  .then(async () => {
    await prisma.$disconnect()
  })
  .catch(async (e) => {
    console.error('❌ Seed failed:', e)
    await prisma.$disconnect()
    process.exit(1)
  })
