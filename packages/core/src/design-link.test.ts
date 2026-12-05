import { describe, expect, it } from 'vitest';
import { readDesignLink, saveDesignLink } from './design-link';

describe('design link', () => {
  it('saves a web link and reads it back, and a newer one replaces it', async () => {
    expect(await readDesignLink('PROJ-1')).toBeNull();
    const a = await saveDesignLink('PROJ-1', ' https://example.com/artifact/one ');
    expect(a.url).toBe('https://example.com/artifact/one');
    expect((await readDesignLink('PROJ-1'))?.url).toBe(a.url);
    await saveDesignLink('PROJ-1', 'https://example.com/artifact/two');
    expect((await readDesignLink('PROJ-1'))?.url).toBe('https://example.com/artifact/two');
  });

  it('refuses text that is not a https link, and keeps the saved one', async () => {
    await saveDesignLink('PROJ-2', 'https://example.com/a');
    await expect(saveDesignLink('PROJ-2', 'not a link')).rejects.toThrow('not a link');
    await expect(saveDesignLink('PROJ-2', 'http://example.com/a')).rejects.toThrow('https://');
    await expect(saveDesignLink('PROJ-2', 'javascript:alert(1)')).rejects.toThrow('https://');
    expect((await readDesignLink('PROJ-2'))?.url).toBe('https://example.com/a');
  });
});
