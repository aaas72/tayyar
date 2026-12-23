import { Catch, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { GitBusyError, GitError, GitOutputTooLargeError, GitTimeoutError, RepositoryStorageMissingError } from './git.errors.js';

const MAPPING: Array<[new (...args: never[]) => GitError, HttpStatus, string]> = [
  [GitTimeoutError, HttpStatus.GATEWAY_TIMEOUT, 'git_timeout'],
  [GitOutputTooLargeError, HttpStatus.PAYLOAD_TOO_LARGE, 'git_output_too_large'],
  [GitBusyError, HttpStatus.SERVICE_UNAVAILABLE, 'git_busy'],
  [RepositoryStorageMissingError, HttpStatus.INTERNAL_SERVER_ERROR, 'repository_storage_missing'],
];

/**
 * Maps Git layer errors to stable codes (GIT_ENGINE_DESIGN §12). The client
 * never sees git's own output; unexpected failures are logged as errors.
 */
@Catch(GitError)
export class GitHttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Git');

  catch(error: GitError, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const match = MAPPING.find(([type]) => error instanceof type);
    const [status, code] = match ? [match[1], match[2]] : [HttpStatus.INTERNAL_SERVER_ERROR, 'internal_error'];
    if (status === HttpStatus.INTERNAL_SERVER_ERROR) this.logger.error(error.message);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (error instanceof GitBusyError) res.setHeader('Retry-After', '5');
    res.status(status).json({ statusCode: status, message: code });
  }
}
