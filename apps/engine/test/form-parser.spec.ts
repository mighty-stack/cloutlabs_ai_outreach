import { parsePublicForm } from '../src/outreach/form-parser';

const parse = (html: string) => parsePublicForm({
  html,
  pageUrl: 'https://brand.example/contact',
  brandUrl: 'https://brand.example',
  fromName: 'CloutLabs',
  replyAddress: 'form-token123@reply.example',
  message: 'A creator partnership inquiry.',
});

describe('public contact form parsing', () => {
  it('fills one simple same-host HTTPS form and preserves hidden fields', () => {
    const result = parse(`<form method="post" action="/contact/send">
      <input type="hidden" name="csrf" value="token">
      <input required name="company">
      <input required type="email" name="email">
      <textarea required name="message"></textarea>
    </form>`);

    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') return;
    expect(result.action).toBe('https://brand.example/contact/send');
    expect(result.fields.get('csrf')).toBe('token');
    expect(result.fields.get('company')).toBe('CloutLabs');
    expect(result.fields.get('email')).toBe('form-token123@reply.example');
    expect(result.fields.get('message')).toBe('A creator partnership inquiry.');
  });

  it.each([
    ['CAPTCHA', '<div class="hcaptcha"></div>'],
    ['external action', '<form method="post" action="https://other.example/send"><textarea name="message"></textarea></form>'],
    ['login form', '<form method="post" action="/account/login"><textarea name="message"></textarea></form>'],
    ['unsupported required input', '<form method="post"><input required name="phone"><textarea name="message"></textarea></form>'],
  ])('flags %s for staff instead of submitting it', (_case, html) => {
    expect(parse(html)).toMatchObject({ kind: 'needs_staff' });
  });
});
