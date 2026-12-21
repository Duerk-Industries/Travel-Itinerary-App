require('./prepare-map-assets.cjs');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const expoCli = path.join(path.dirname(require.resolve('expo/package.json')), 'bin', 'cli');

const HOME_URL = 'https://wander-bunnies.com/';
const PRIVACY_URL = 'https://wander-bunnies.com/privacy.html';
const TERMS_URL = 'https://wander-bunnies.com/terms.html';
const BROWSER_TITLE = 'WanderBunnies | Group trips without the chaos';
const APP_DESCRIPTION =
  'WanderBunnies is a collaborative trip-planning application that helps friends, families and travel groups create shared itineraries, organize flights and lodging, track expenses, and maintain packing lists.';

const APP_STORE_URL = 'https://apps.apple.com/app/id6758962431';
const card = 'background:#FFFFFF;padding:16px;border:1px solid #E2E2DE;border-radius:12px';

// Mirrors the sections of components/LandingPage.tsx so crawlers and Google's reviewers see the
// same page before React loads. Keep the two in step.
const STATIC_PUBLIC_SECTION = `
      <div id="static-landing-preview" style="background:#F6F6F3;color:#0A0A0A;padding:40px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.6;max-width:960px;margin:0 auto;text-align:center;">
        <header>
          <h1 style="font-size:32px;font-weight:bold;margin-bottom:8px">WanderBunnies</h1>
          <h2 style="font-size:26px;font-weight:bold;margin:4px 0 6px">Group trips without the chaos.</h2>
          <p style="font-size:18px;font-weight:500;color:#4A4A48;margin:0 0 24px">Plan the itinerary, chat, and split costs in one shared trip.</p>
          <p style="margin:0 0 8px"><a href="${HOME_URL}" style="display:inline-block;background:#0A0A0A;color:#FFFFFF;font-weight:bold;padding:14px 48px;border-radius:10px;text-decoration:none">Plan a trip</a></p>
          <p style="font-size:14px;color:#4A4A48;margin:0 0 16px">Free to start. No credit card needed.</p>
          <p style="margin:0 0 40px"><a href="${APP_STORE_URL}" style="color:#0A0A0A;text-decoration:underline">Download on the App Store</a></p>
        </header>

        <section style="text-align:left;margin-bottom:40px">
          <h2 style="font-size:22px;font-weight:bold;text-align:center;margin-bottom:16px">One app instead of three</h2>
          <p style="${card};margin-bottom:16px">
            WanderBunnies is a collaborative trip-planning app that helps friends, families and travel groups create
            shared itineraries, organize flights and lodging, track expenses, and maintain packing lists. The application
            integrates with Google APIs to provide secure authentication.
          </p>
          <ul style="list-style:none;padding:0;display:grid;gap:12px">
            <li style="${card}">✓ Collaborative Planning: Build a shared day-by-day itinerary with flights, lodging, activities, and car rentals that everyone in your group can see and edit.</li>
            <li style="${card}">✓ Shared Expenses: Split and track shared costs with automatic balances for each traveler, so everyone can settle up.</li>
            <li style="${card}">✓ AI Itinerary Generation: Generate intelligent itinerary suggestions based on your destinations and dates.</li>
            <li style="${card}">✓ Real-time Collaboration: Chat with your group and see who is online and planning with you.</li>
            <li style="${card}">✓ Packing &amp; Notes: Shared packing lists and trip-wide notes keep all your travel details in one place.</li>
          </ul>
        </section>

        <section style="margin-bottom:40px">
          <h2 style="font-size:22px;font-weight:bold;margin-bottom:16px">What travelers say</h2>
          <div style="display:grid;gap:12px;text-align:left">
            <blockquote style="${card};margin:0"><em>“I haven't been able to organize all my trips together in one place until I found WanderBunnies. Will definitely be using this more!”</em><br><strong>— Sunny L.</strong></blockquote>
            <blockquote style="${card};margin:0"><em>“I love that you are able to plan trips together with groups. The follower feature also works great, now my kids know what's going on while I am travelling.”</em><br><strong>— Charlotte C.</strong></blockquote>
            <blockquote style="${card};margin:0"><em>“Great app! Cost splitting is easier and not locked behind paywalls”</em><br><strong>— Edward N.</strong></blockquote>
          </div>
        </section>

        <section style="margin-bottom:40px">
          <h2 style="font-size:22px;font-weight:bold;margin-bottom:8px">Pricing</h2>
          <p style="color:#4A4A48">Planning together and splitting costs are free. Premium is for frequent travelers and big groups.</p>
          <div style="display:grid;gap:12px;text-align:left">
            <div style="${card}"><strong>Free: $0 forever.</strong> Up to 3 active trips, up to 6 travelers per trip, shared itinerary, chat and packing lists, cost splitting and settle-up, and 5 AI itineraries a month.</div>
            <div style="${card}"><strong>Premium: $5 a month, or $35 a year.</strong> Everything in Free, plus up to 250 active trips and 200 travelers per trip, unlimited AI itineraries, receipt scanning, and importing bookings from your email and Gmail.</div>
          </div>
          <p style="font-size:12px;color:#4A4A48">Prices in US dollars. Sales tax may apply.</p>
        </section>

        <section style="background:#ECECE8;padding:32px;border-radius:12px;border:1px solid #D5D5D0;text-align:left;margin-bottom:40px">
          <h3 style="font-size:18px;font-weight:bold;color:#0A0A0A;margin-bottom:16px;text-align:center">Google User Data Disclosure</h3>
          <p style="font-size:14px;color:#2E2E2C;margin-bottom:16px">
            WanderBunnies requests specific permissions from your Google Account to provide its core functionality.
            We adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy" style="font-weight:bold;color:#0A0A0A;text-decoration:underline">Google API Services User Data Policy</a>, including Limited Use requirements.
          </p>
          <div style="display:grid;gap:12px">
            <div style="background:#FFFFFF;padding:12px;border-radius:8px;border:1px solid #E2E2DE">
              <p style="font-size:14px;margin:0"><strong>Google Identity:</strong> We use your Google profile (name and email) to uniquely identify you within your travel groups and to provide a secure, password-less sign-in experience.</p>
            </div>
            <div style="background:#FFFFFF;padding:12px;border-radius:8px;border:1px solid #E2E2DE">
              <p style="font-size:14px;margin:0"><strong>Data Privacy:</strong> Your Google data is used exclusively for the features you authorize. We do not sell your data, use it for advertising, or allow any third-party access except as required to provide the service.</p>
            </div>
          </div>
          <p style="font-size:14px;color:#0A0A0A;text-align:center;margin-top:24px;border-top:1px solid #D5D5D0;padding-top:16px">
            Full details are available in our <a href="${PRIVACY_URL}" style="font-weight:bold;text-decoration:underline;color:#0A0A0A">Privacy Policy</a>.
          </p>
        </section>

        <footer style="margin-top:40px;padding-top:24px;border-top:1px solid #E2E2DE;font-size:14px;color:#4A4A48">
          <nav style="margin-bottom:16px">
            <a href="${PRIVACY_URL}" style="color:#0A0A0A;text-decoration:underline">Privacy Policy</a> ·
            <a href="${TERMS_URL}" style="color:#0A0A0A;text-decoration:underline">Terms of Service</a> ·
            <a href="https://wander-bunnies.com/cookies.html" style="color:#0A0A0A;text-decoration:underline">Cookie Policy</a> ·
            <a href="https://wander-bunnies.com/privacy-choices.html" style="color:#0A0A0A;text-decoration:underline">Your Privacy Choices</a>
          </nav>
          <p>© 2026 WanderBunnies · Owned and operated by Tristan Duerk, all rights reserved</p>
        </footer>
      </div>`;

const NOSCRIPT_PUBLIC_SECTION = `
    <noscript id="static-app-noscript">
      <main>
        <h1>WanderBunnies</h1>

        <p>
          WanderBunnies is a collaborative trip-planning application that helps
          friends, families and travel groups create shared itineraries, organize
          flights and lodging, track expenses, and maintain packing lists.
        </p>

        <h2>Google account integration</h2>

        <p>
          Google Sign-In is used to authenticate your account.
        </p>

        <p>
          <a href="https://wander-bunnies.com/privacy.html">Privacy Policy</a>
          ·
          <a href="https://wander-bunnies.com/terms.html">Terms of Service</a>
        </p>
      </main>
    </noscript>`;

const getOutputDirectory = (args) => {
  const outputDirFlag = args.find((arg) => arg.startsWith('--output-dir='));
  if (outputDirFlag) return path.resolve(process.cwd(), outputDirFlag.slice('--output-dir='.length));

  const outputDirIndex = args.indexOf('--output-dir');
  if (outputDirIndex >= 0 && args[outputDirIndex + 1]) {
    return path.resolve(process.cwd(), args[outputDirIndex + 1]);
  }

  return path.resolve(process.cwd(), 'dist');
};

const addPublicMetadata = (args) => {
  const indexPath = path.join(getOutputDirectory(args), 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Expo export completed but ${indexPath} was not found.`);
  }

  let html = fs.readFileSync(indexPath, 'utf8');

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${BROWSER_TITLE}</title>`);

  if (!/<meta\s+name=["']description["']/i.test(html)) {
    const metadata = [
      `<meta name="description" content="${APP_DESCRIPTION}" />`,
      '<meta name="application-name" content="WanderBunnies" />',
      `<meta property="og:title" content="${BROWSER_TITLE}" />`,
      '<meta property="og:url" content="https://wander-bunnies.com/" />',
      '<meta property="og:description" content="WanderBunnies is the group trip app that keeps the plan, the chat and the money in one place." />',
      '<meta property="og:type" content="website" />',
    ].join('\n    ');
    html = html.replace(
      /(<meta\s+name=["']viewport["'][^>]*>)/i,
      `$1\n    ${metadata}`,
    );
  }

  if (!html.includes('rel="canonical"')) {
    html = html.replace('</head>', '    <link rel="canonical" href="https://wander-bunnies.com/" />\n  </head>');
  }

  const staticSection = `${STATIC_PUBLIC_SECTION}\n${NOSCRIPT_PUBLIC_SECTION}`;
  // Inject the static landing content into the root div so it's there as "ordinary static HTML".
  // This content will be shown until React hydrates and clears it.
  // This satisfies Google's "ordinary static or server-rendered HTML" requirement.
  if (html.includes('<div id="root"></div>')) {
    html = html.replace('<div id="root"></div>', `<div id="root">${staticSection}</div>`);
  } else if (html.includes('<div id="root">')) {
     // fallback if root div has attributes or content
     html = html.replace(/(<div id="root"[^>]*>)/i, `$1${staticSection}`);
  } else {
    // legacy fallback
    html = html.replace(/(<body[^>]*>)/i, `$1\n    ${staticSection}`);
  }

  fs.writeFileSync(indexPath, html);
  console.log(`Added public app metadata and no-JavaScript description to ${indexPath}`);
};

// A web export is a production artifact. Expo would otherwise bake in EXPO_PUBLIC_BACKEND_URL from
// the developer's local app/.env (e.g. a test domain), and on any non-localhost origin the web app
// uses that configured URL instead of its own origin -- so the live site ends up calling another
// host and the Content-Security-Policy connect-src blocks it. Expo never overrides a variable that
// is already set in the environment, and expo.config.shared.cjs reloads .env with override:true, so
// the URL is also passed as WANDERBUNNIES_EXPORT_BACKEND_URL. Production is the default unless the
// caller explicitly sets EXPO_PUBLIC_BACKEND_URL (for example when exporting for a test deployment).
const exportBackendUrl = process.env.EXPO_PUBLIC_BACKEND_URL || 'https://wander-bunnies.com';
console.log(`Exporting web build with EXPO_PUBLIC_BACKEND_URL=${exportBackendUrl}`);

const child = spawn(process.execPath, [expoCli, 'export', '--platform', 'web', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    EXPO_NO_SENTRY_METRO: '1',
    EXPO_PUBLIC_BACKEND_URL: exportBackendUrl,
    // Read by expo.config.shared.cjs, which loads .env files with override:true and would
    // otherwise replace EXPO_PUBLIC_BACKEND_URL with the local app/.env value.
    WANDERBUNNIES_EXPORT_BACKEND_URL: exportBackendUrl,
    // Expo emits workspace-root-relative entry and lazy-module paths in this
    // monorepo. Keep Metro's server root aligned during static web exports,
    // just as the local web launcher does.
    WANDERBUNNIES_WEB_DEV: '1',
  },
});

child.on('exit', (code) => {
  if (code === 0) {
    try {
      addPublicMetadata(process.argv.slice(2));
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  }
  process.exit(code ?? 0);
});
