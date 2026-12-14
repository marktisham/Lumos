import { formatLogArgs } from './LogRedaction';

/**
 * Captures console output so it can be returned to a caller (for example the refresh_brokers tool, whose
 * output reaches the chat). Captured text goes through formatLogArgs, so errors are described without
 * their request headers and credentials are masked.
 */
export class ConsoleLogger {
	private logs: string[] = [];
	private capturing: boolean = false;
	private originalConsoleLog: typeof console.log;
	private originalConsoleWarn: typeof console.warn;
	private originalConsoleError: typeof console.error;

	constructor() {
		this.originalConsoleLog = console.log;
		this.originalConsoleWarn = console.warn;
		this.originalConsoleError = console.error;
	}

	public StartCapture(): void {
		if (this.capturing) {
			return;
		}

		this.capturing = true;
		this.logs = [];

		console.log = (...args: any[]) => {
			const message = formatLogArgs(args);
			this.logs.push(`[LOG] ${message}`);
			this.originalConsoleLog.apply(console, args);
		};

		console.warn = (...args: any[]) => {
			const message = formatLogArgs(args);
			this.logs.push(`[WARN] ${message}`);
			this.originalConsoleWarn.apply(console, args);
		};

		console.error = (...args: any[]) => {
			const message = formatLogArgs(args);
			this.logs.push(`[ERROR] ${message}`);
			this.originalConsoleError.apply(console, args);
		};
	}

	public StopCapture(): void {
		if (!this.capturing) {
			return;
		}

		console.log = this.originalConsoleLog;
		console.warn = this.originalConsoleWarn;
		console.error = this.originalConsoleError;
		this.capturing = false;
	}

	public GetLogs(): string[] {
		return [...this.logs];
	}

	public GetLogsAsText(): string {
		return this.logs.join('\n');
	}

	public Clear(): void {
		this.logs = [];
	}
}
