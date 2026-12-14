// Client-side logic for the brokers page

let isResyncInProgress = false;

function initETradeAuth(): void {
  const authButton = document.getElementById('etradeAuthButton') as HTMLButtonElement | null;
  const verificationForm = document.getElementById('etradeVerificationForm') as HTMLElement | null;
  const verificationCodeInput = document.getElementById('etradeVerificationCode') as HTMLInputElement | null;
  const submitCodeButton = document.getElementById('etradeSubmitCodeButton') as HTMLButtonElement | null;

  if (!authButton || !verificationForm || !verificationCodeInput || !submitCodeButton) {
    console.error('E*TRADE auth elements not found');
    return;
  }

  // Handle auth button click - initiate OAuth1 flow
  authButton.addEventListener('click', async () => {
    authButton.disabled = true;
    authButton.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Initiating...';

    // Open the tab now, while we are still inside the click, so the popup blocker allows it.
    // It is pointed at the E*TRADE URL once the server returns it.
    let authWindow: Window | null = null;
    try {
      authWindow = window.open('', '_blank');
      if (authWindow) {
        authWindow.document.title = 'Connecting to E*TRADE...';
        authWindow.document.body.textContent = 'Connecting to E*TRADE...';
      }
    } catch {
      authWindow = null;
    }

    try {
      const response = await fetch('/request/brokers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ action: 'etrade-initiate-auth' })
      });

      const result = await response.json();

      if (result.success && result.authUrl) {
        // Send the tab opened above to the E*TRADE authorization page
        let tabOpened = false;
        if (authWindow && !authWindow.closed) {
          try {
            authWindow.opener = null;
            authWindow.location.href = result.authUrl;
            tabOpened = true;
          } catch {
            tabOpened = false;
          }
        }
        // The tab was blocked: show the link so the user can open it themselves
        let authLink = document.getElementById('etradeAuthLink') as HTMLElement | null;
        if (!tabOpened) {
          if (!authLink) {
            authLink = document.createElement('div');
            authLink.id = 'etradeAuthLink';
            authLink.className = 'alert alert-warning small mb-2';
            verificationForm.insertBefore(authLink, verificationForm.firstChild);
          }
          authLink.textContent = 'Your browser blocked the E*TRADE tab. Open this link to authorize: ';
          const a = document.createElement('a');
          a.href = result.authUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = 'Authorize on E*TRADE';
          authLink.appendChild(a);
        } else if (authLink) {
          authLink.remove();
        }
        
        // Hide error alert if present
        const errorAlert = document.getElementById('etradeErrorAlert');
        if (errorAlert) {
          errorAlert.style.display = 'none';
        }
        
        // Show verification code form
        verificationForm.style.display = 'block';
        authButton.innerHTML = '<i class="fa-solid fa-key me-2"></i>Authorization In Progress...';
        verificationCodeInput.focus();
      } else {
        throw new Error(result.error || 'Failed to initiate authorization');
      }
    } catch (error) {
      console.error('Failed to initiate E*TRADE auth:', error);
      if (authWindow && !authWindow.closed) {
        authWindow.close();
      }
      alert(`Failed to initiate authorization: ${error instanceof Error ? error.message : String(error)}`);
      authButton.disabled = false;
      authButton.innerHTML = '<i class="fa-solid fa-key me-2"></i>Authorize E*TRADE API';
    }
  });

  // Handle verification code submission
  submitCodeButton.addEventListener('click', async () => {
    const verificationCode = verificationCodeInput.value.trim();

    if (!verificationCode) {
      alert('Please enter the verification code from E*TRADE');
      return;
    }

    submitCodeButton.disabled = true;
    submitCodeButton.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Submitting...';

    try {
      const response = await fetch('/request/brokers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'etrade-complete-auth',
          verificationCode: verificationCode
        })
      });

      const result = await response.json();

      if (result.success) {
        // Success - reload the page to show updated status
        window.location.reload();
      } else {
        throw new Error(result.error || 'Failed to complete authorization');
      }
    } catch (error) {
      console.error('Failed to complete E*TRADE auth:', error);
      alert(`Failed to complete authorization: ${error instanceof Error ? error.message : String(error)}`);
      submitCodeButton.disabled = false;
      submitCodeButton.innerHTML = '<i class="fa-solid fa-check me-2"></i>Submit Code';
    }
  });

  // Allow Enter key to submit verification code
  verificationCodeInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      submitCodeButton.click();
    }
  });
}

function initFullResync(): void {
  const resyncButton = document.getElementById('fullResyncButton') as HTMLButtonElement | null;
  const spinner = document.getElementById('resyncSpinner') as HTMLElement | null;
  const statusDiv = document.getElementById('resyncStatus') as HTMLElement | null;

  if (!resyncButton || !spinner || !statusDiv) {
    console.error('Full resync elements not found');
    return;
  }

  resyncButton.addEventListener('click', async () => {
    console.log('Import Broker Data button clicked');
    if (isResyncInProgress) {
      console.log('Import already in progress, ignoring click');
      return;
    }

    isResyncInProgress = true;
    resyncButton.disabled = true;
    spinner.classList.remove('d-none');
    statusDiv.innerHTML = '';

    try {
      const response = await fetch('/request/fullResync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });

      const result = await response.json();
      console.log('Import result:', result);

      if (result.success) {
        statusDiv.innerHTML = `
          <div class="alert alert-success d-flex align-items-center">
            <i class="fa-solid fa-check-circle me-3 fs-4"></i>
            <div>
              <strong>Success!</strong>
              <p class="mb-0 small">${escapeHtml(result.message)}</p>
            </div>
          </div>
        `;
        // If we were in zero state, reload the page as we may now have accounts
        try {
          // window.IN_ZERO_STATE is set by the server-rendered template
          if ((window as any).IN_ZERO_STATE === true || (window as any).IN_ZERO_STATE === 'true') {
            console.log('Zero state detected on client; navigating to home after import');
            window.location.href = '/home';
            return;
          }
        } catch (e) {
          console.warn('Error checking IN_ZERO_STATE:', e);
        }
      } else {
        statusDiv.innerHTML = `
          <div class="alert alert-danger d-flex align-items-center">
            <i class="fa-solid fa-exclamation-triangle me-3 fs-4"></i>
            <div>
              <strong>Error</strong>
              <p class="mb-0 small">${escapeHtml(result.message)}</p>
              ${result.error ? `<pre class="mb-0 mt-2 small">${escapeHtml(result.error)}</pre>` : ''}
            </div>
          </div>
        `;
      }
    } catch (error) {
      console.error('Full resync failed:', error);
      statusDiv.innerHTML = `
        <div class="alert alert-danger d-flex align-items-center">
          <i class="fa-solid fa-exclamation-triangle me-3 fs-4"></i>
          <div>
            <strong>Error</strong>
            <p class="mb-0 small">Failed to complete full resync: ${escapeHtml(error instanceof Error ? error.message : String(error))}</p>
          </div>
        </div>
      `;
    } finally {
      isResyncInProgress = false;
      resyncButton.disabled = false;
      spinner.classList.add('d-none');
    }
  });
}

const BROKER_LABELS: Record<string, string> = { etrade: 'E*TRADE', schwab: 'Schwab' };

interface ConnectionTestResult {
  success: boolean;
  connected?: boolean;
  accountCount?: number;
  elapsedMs?: number;
  checkedAt?: string;
  error?: string;
}

// Render a connection test result with DOM nodes (textContent only, so broker
// error text is never interpreted as HTML)
function renderConnectionResult(target: HTMLElement, broker: string, result: ConnectionTestResult): void {
  const label = BROKER_LABELS[broker] || broker;
  const ok = result.success && result.connected === true;
  const box = document.createElement('div');
  box.className = `alert ${ok ? 'alert-success' : 'alert-danger'} d-flex align-items-start mb-2`;

  const icon = document.createElement('i');
  icon.className = `fa-solid ${ok ? 'fa-circle-check' : 'fa-circle-xmark'} me-2 mt-1`;
  box.appendChild(icon);

  const body = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = ok ? `${label} connection works.` : `${label} connection failed.`;
  body.appendChild(title);

  const detail = document.createElement('div');
  detail.className = 'small';
  if (ok) {
    const count = result.accountCount ?? 0;
    detail.textContent = `${label} returned ${count} account${count === 1 ? '' : 's'} in ${result.elapsedMs ?? '?'} ms.`;
  } else {
    detail.textContent = result.error || 'No details were returned.';
  }
  body.appendChild(detail);

  if (result.checkedAt) {
    const when = document.createElement('div');
    when.className = 'small text-muted';
    when.textContent = `Checked ${new Date(result.checkedAt).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} ET`;
    body.appendChild(when);
  }

  box.appendChild(body);
  target.replaceChildren(box);
}

async function testConnection(broker: string): Promise<ConnectionTestResult> {
  try {
    const response = await fetch('/request/brokers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'test-connection', broker }),
    });
    const result: ConnectionTestResult = await response.json().catch(() => ({ success: false, error: `HTTP ${response.status}` }));
    if (!response.ok && !result.error) result.error = `HTTP ${response.status}`;
    return result;
  } catch (error) {
    return { success: false, error: `Could not reach Lumos: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function renderPendingRow(target: HTMLElement, broker: string): void {
  const box = document.createElement('div');
  box.className = 'alert alert-light border d-flex align-items-center mb-2';
  const spinner = document.createElement('span');
  spinner.className = 'spinner-border spinner-border-sm me-2';
  box.appendChild(spinner);
  box.appendChild(document.createTextNode(`Testing ${BROKER_LABELS[broker] || broker}...`));
  target.replaceChildren(box);
}

// One button tests every broker that has API keys, all at once. Each broker
// gets its own row in the results panel, filled in as its answer comes back.
function initConnectionTests(): void {
  const button = document.getElementById('testConnectionsButton') as HTMLButtonElement | null;
  const panel = document.getElementById('connectionTestResults') as HTMLElement | null;
  if (!button || !panel) return;
  const brokers = (button.dataset.testBrokers || '').split(',').filter(Boolean);
  const original = button.innerHTML;

  button.addEventListener('click', async () => {
    button.disabled = true;
    button.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Testing...';
    panel.classList.remove('d-none');
    const rows = brokers.map(broker => {
      const row = document.createElement('div');
      row.dataset.testResult = broker;
      renderPendingRow(row, broker);
      return row;
    });
    panel.replaceChildren(...rows);

    try {
      await Promise.all(brokers.map(async (broker, i) => {
        renderConnectionResult(rows[i], broker, await testConnection(broker));
      }));
    } finally {
      button.disabled = false;
      button.innerHTML = original;
    }
  });
}

// After the Schwab sign-in returns to /brokers?code=...&state=..., the server has
// already used the code. Drop those parameters from the address bar so a browser
// reload does not send a spent code again (which would show a false error).
function clearOAuthCallbackParams(): void {
  const url = new URL(window.location.href);
  const callbackParams = ['code', 'state', 'error', 'error_description', 'session'];
  if (!callbackParams.some(p => url.searchParams.has(p))) return;
  callbackParams.forEach(p => url.searchParams.delete(p));
  window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  clearOAuthCallbackParams();
  initETradeAuth();
  initFullResync();
  initConnectionTests();
});
