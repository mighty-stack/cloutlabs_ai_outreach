import { estimateApifyEventChargeMicros, normalizeApifyRows, normalizeHunterCompanies } from '../src/outreach/discovery.service';

describe('discovery result normalization', () => {
  it('keeps unique valid Hunter domains and ignores malformed results', () => {
    const candidates = normalizeHunterCompanies({
      data: [
        { domain: 'brand.example', organization: 'Brand' },
        { domain: 'www.brand.example', organization: 'Duplicate' },
        { domain: 'not a domain', organization: 'Invalid' },
      ],
    }, 10);

    expect(candidates.map(({ domain, name }) => [domain, name])).toEqual([['brand.example', 'Brand']]);
  });

  it('imports only generic own-domain emails and HTTPS form URLs for requested domains', () => {
    const rows = normalizeApifyRows([
      {
        domain: 'brand.example',
        emails: [
          { value: 'sales@brand.example', kind: 'sales', ownDomain: true, foundOn: 'https://brand.example/contact' },
          { value: 'person@brand.example', kind: 'personal', ownDomain: true },
          { value: 'info@agency.example', kind: 'general', ownDomain: false },
        ],
        emailList: ['hello@brand.example', 'person@brand.example'],
        forms: ['http://brand.example/contact', 'https://brand.example/contact'],
      },
      { domain: 'other.example', emailList: ['hello@other.example'] },
    ], new Set(['brand.example']));

    expect(rows.get('brand.example')?.contacts?.map((contact) => contact.email)).toEqual([
      'sales@brand.example',
      'hello@brand.example',
    ]);
    expect(rows.get('brand.example')?.contact_forms?.map((form) => form.url)).toEqual(['https://brand.example/contact']);
    expect(rows.has('other.example')).toBe(false);
  });

  it('reserves and settles Apify event charges conservatively without exceeding the budget', () => {
    const items = [
      { domain: 'brand.example', bestEmail: 'sales@brand.example' },
      { domain: 'brand.example', emailList: ['hello@brand.example'] },
      { domain: 'other.example', bestEmail: 'hello@other.example' },
      { domain: 'no-email.example', emailList: [] },
    ];

    expect(estimateApifyEventChargeMicros(items, new Set(['brand.example', 'no-email.example']), 10_000)).toBe(5_000);
    expect(estimateApifyEventChargeMicros(items, new Set(['brand.example']), 2_000)).toBe(2_000);
  });
});
