import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { DeviceLinkCodeSchema, DeviceLinkExchangeRequestSchema, type DeviceLink, type DeviceLinkExchangeRequest } from '@tayyar/shared';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentSession, Public } from './auth.decorators.js';
import { DeviceLinkService } from './device-link.service.js';
import type { ValidSession } from './session.service.js';

/** Code guesses per IP; a code has 144 random bits and lives 10 minutes. */
export const DEVICE_LINK_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

/** Plain text, never cached; set only on success so that errors stay JSON. */
function plain(res: Response, text: string): string {
  res.type('text/plain; charset=utf-8').setHeader('Cache-Control', 'no-store');
  return text;
}

/** "Connect your computer" (ADR-080). */
@Controller('v1')
export class DeviceLinkController {
  constructor(private readonly links: DeviceLinkService) {}

  /** Session only (no PAT): a token cannot mint another token. */
  @Post('user/device-links')
  @HttpCode(HttpStatus.CREATED)
  issue(@CurrentSession() session: ValidSession, @Client() client: ClientContext): Promise<DeviceLink> {
    return this.links.issue(session, client);
  }

  /** `curl … | sh` fetches this. Public: the code in the path is the secret, and the exchange decides whether it is good. */
  @Public()
  @Get('connect/:code')
  async script(@Param('code', { schema: DeviceLinkCodeSchema }) code: string, @Res({ passthrough: true }) res: Response): Promise<string> {
    return plain(res, await this.links.script(code));
  }

  /** Called by the script; answers in plain lines so that sh needs no JSON parser. */
  @Public()
  @Throttle(DEVICE_LINK_THROTTLE)
  @Post('connect/exchange')
  @HttpCode(HttpStatus.OK)
  async exchange(
    @Body({ schema: DeviceLinkExchangeRequestSchema }) body: DeviceLinkExchangeRequest,
    @Client() client: ClientContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return plain(res, await this.links.exchange(body.code, body.device, client));
  }
}
