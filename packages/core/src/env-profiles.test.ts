import { describe, expect, it } from 'vitest';
import { parseEnvProfiles, pickEnvProfile } from './env-profiles';

const FILE = `# API
API_URL=https://api.example.com

# API_TOKEN_ID=old
# API_TOKEN_SECRET=old

# Main org - North
API_TOKEN_ID=north-id
API_TOKEN_SECRET=north-secret

# Test Org - South
#API_TOKEN_ID=south-id
#API_TOKEN_SECRET="south-secret"

# Other region
# API_URL=https://other.example.com
# API_TOKEN_ID=other-id
# API_TOKEN_SECRET=other-secret
`;

describe('parseEnvProfiles', () => {
  it('reads each labeled block that sets the key, active or commented out', () => {
    expect(parseEnvProfiles(FILE, 'API_TOKEN_ID')).toEqual([
      {
        label: 'Main org - North',
        vars: { API_TOKEN_ID: 'north-id', API_TOKEN_SECRET: 'north-secret' }
      },
      {
        label: 'Test Org - South',
        vars: { API_TOKEN_ID: 'south-id', API_TOKEN_SECRET: 'south-secret' }
      },
      {
        label: 'Other region',
        vars: {
          API_URL: 'https://other.example.com',
          API_TOKEN_ID: 'other-id',
          API_TOKEN_SECRET: 'other-secret'
        }
      }
    ]);
  });

  it('skips a block with no label, and a block without the key', () => {
    const labels = parseEnvProfiles(FILE, 'API_TOKEN_ID').map((p) => p.label);
    expect(labels).not.toContain('API');
    expect(parseEnvProfiles(FILE, 'MISSING')).toEqual([]);
  });
});

describe('pickEnvProfile', () => {
  const profiles = parseEnvProfiles(FILE, 'API_TOKEN_ID');

  it('picks by a part of the label, case ignored', () => {
    expect(pickEnvProfile(profiles, 'south').label).toBe('Test Org - South');
  });

  it('refuses a text that matches more than one or none', () => {
    expect(() => pickEnvProfile(profiles, 'org')).toThrow(/more than one/);
    expect(() => pickEnvProfile(profiles, 'east')).toThrow(/No env profile matches "east"/);
  });
});
