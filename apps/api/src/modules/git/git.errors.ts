/**
 * Errors of the Git layer. They carry no user input and no git output
 * beyond what is safe to log; GitHttpErrorFilter maps them to stable codes
 * (GIT_ENGINE_DESIGN §12) without exposing stderr to the client.
 */
export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The process ran longer than its timeout and was killed. */
export class GitTimeoutError extends GitError {}

/** stdout grew past the limit and the process was killed. */
export class GitOutputTooLargeError extends GitError {}

/** Too many git processes are queued already. */
export class GitBusyError extends GitError {}

/** The binary could not be started. */
export class GitUnavailableError extends GitError {}

/** A command that should not fail did; the message holds the subcommand and exit code only. */
export class GitCommandError extends GitError {
  constructor(
    readonly subcommand: string,
    readonly exitCode: number,
  ) {
    super(`git ${subcommand} exited with ${exitCode}`);
  }
}

/** The repository exists in the database but not on disk (GIT_ENGINE §12). */
export class RepositoryStorageMissingError extends GitError {}
