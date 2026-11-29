import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Public } from '../auth/actor';

/** The staff console is plain files in /console at the repository root (no build step). In the Docker image it is at /app/console. */
const DIR = join(__dirname, '..', '..', '..', '..', 'console');

const FILES = {
  index: { file: 'index.html', type: 'text/html; charset=utf-8' },
  js: { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  css: { file: 'app.css', type: 'text/css; charset=utf-8' },
  logo: { file: 'logo.png', type: 'image/png' },
  favicon: { file: 'favicon.png', type: 'image/png' },
} as const;

/** Serves the CloutLabs Outreach Console at /v1/console/. Everything that matters is protected by the staff sign-in on the API calls it makes. */
@Controller('console')
export class ConsoleController {
  private readonly cache = new Map<string, Buffer>();

  private send(res: Response, key: keyof typeof FILES) {
    const { file, type } = FILES[key];
    let body = this.cache.get(file);
    if (!body) {
      body = readFileSync(join(DIR, file));
      this.cache.set(file, body);
    }
    res
      .setHeader('content-type', type)
      .setHeader('cache-control', key === 'index' ? 'no-cache' : 'public, max-age=300')
      .setHeader('x-content-type-options', 'nosniff')
      .setHeader('x-frame-options', 'DENY')
      .setHeader('referrer-policy', 'no-referrer')
      .setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
      .send(body);
  }

  @Public() @Get() index(@Res() res: Response) { this.send(res, 'index'); }
  @Public() @Get('app.js') js(@Res() res: Response) { this.send(res, 'js'); }
  @Public() @Get('app.css') css(@Res() res: Response) { this.send(res, 'css'); }
  @Public() @Get('logo.png') logo(@Res() res: Response) { this.send(res, 'logo'); }
  @Public() @Get('favicon.png') favicon(@Res() res: Response) { this.send(res, 'favicon'); }
}
