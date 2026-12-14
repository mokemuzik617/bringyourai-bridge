/**
 * Self-hosted app kits (Wave 3, 12-08): open-source apps the client runs on their own server with Docker, deployed by
 * the "Your own server (Docker)" option. These kits copy no code: the repo holds a compose folder that pins the app's
 * official image, and the source repo is pinned only for the license and the credit line.
 * Every pin was checked on the day in `checked`: the license file at the commit, and the image's tag and its digest
 * (`tag@sha256:...`: the digest is what runs, so a re-pushed tag can't change it; the tag says which release it is).
 * tools/kits/check.mjs re-checks both weekly. Copyleft is allowed here (12-08); each kit says what its license asks.
 */
import type { KitSource } from './templates.js';

type Src = KitSource & { runtime: 'docker'; image: string; guide: string };
const s = (repo: string, ref: string, name: string, license: KitSource['license'], image: string, guide: string, extra: Pick<KitSource, 'openCore' | 'licenseFile'> = {}): Src =>
  ({ repo, ref, name, license, image, guide, checked: '2026-12-08', ...extra, runtime: 'docker' });

export const SELFHOST_SOURCES = Object.freeze({
  calcom: s('calcom/cal.com', '1c193cca8682b33b9866c792186033f7ef886682', 'Cal.com', 'AGPL-3.0', 'docker.io/calcom/cal.com:v6.2.0@sha256:ace3bb1219fb7306585ab9f4d94d41af7ee064c343db0498173436bbe857bd49', 'https://cal.com/docs/self-hosting/docker', { openCore: true }),
  umami: s('umami-software/umami', '4ec811d74d063710dc8f1785b629e8f02fe2c92b', 'Umami', 'MIT', 'ghcr.io/umami-software/umami:3.5.1@sha256:3a7d6bc4a873db874c0674fd38cddb2507d416dc7beccacd19e2d196d02222a0', 'https://umami.is/docs/install'),
  ghost: s('TryGhost/Ghost', '5bdcd99b5910ad401aac13999f4f036ee679267f', 'Ghost', 'MIT', 'docker.io/library/ghost:6.81.2-alpine@sha256:f95d7870fe68a6f3724f63d54358323501e0a733b408b6980d354025dfe5fff3', 'https://docs.ghost.org/install/docker'),
  uptimeKuma: s('louislam/uptime-kuma', '949f45d0deb5a2d16631e8b4cf1c3e0ac25a8b05', 'Uptime Kuma', 'MIT', 'docker.io/louislam/uptime-kuma:2.5.13@sha256:d4cc60d8f4f2b103425ae4206ddbb2f2cc8f01b3280c7b9f9b4f1a5dc9eb279e', 'https://github.com/louislam/uptime-kuma/wiki'),
  bookstack: s('BookStackApp/BookStack', 'c22fa8d16c01c0bdc4fb907d3080558327208554', 'BookStack', 'MIT', 'lscr.io/linuxserver/bookstack:26.09.3@sha256:d7d8ec7e1833ad27062475edbe18a234c15ed65033cea94a7aa7638fd3ae0f02', 'https://www.bookstackapp.com/docs/admin/installation/'),
  inventree: s('inventree/InvenTree', 'af1677776f54cf1dc60cf16d7d32951c1e26ecc2', 'InvenTree', 'MIT', 'docker.io/inventree/inventree:1.7.5@sha256:c5d91525cec6c91d11057068993601fb8769ca7bdebe999f06ba7e93af4bec5a', 'https://docs.inventree.org/en/stable/start/docker/'),
  shlink: s('shlinkio/shlink', '614c55abab0bed169883e4bbaf8f79b9cab27a4f', 'Shlink', 'MIT', 'docker.io/shlinkio/shlink:5.1.9@sha256:248d38c8d7fdba90d9e0c3c7ea9e73ef73ec9f54f7f46faf8f369153cc889aab', 'https://shlink.io/documentation/install-docker-image/'),
  appsmith: s('appsmithorg/appsmith', 'a3f40ad93fcd8c0998627a9afb503a4a201c2b7a', 'Appsmith Community', 'Apache-2.0', 'docker.io/appsmith/appsmith-ce:v2.7.3@sha256:5d77d11240fb8f0348705e8162219bbfb474af380ad874536d1252577cf51ce4', 'https://docs.appsmith.com/getting-started/setup/installation-guides/docker'),
  activepieces: s('activepieces/activepieces', '90afd9219c93ef0aa63e08ab113831fa43fd4bf6', 'Activepieces', 'MIT', 'docker.io/activepieces/activepieces:0.94.0@sha256:be0ff0426f5fa81e4c60d2ee8cef17bed2d5d053726b001949b4e5cd02c96f45', 'https://www.activepieces.com/docs/install/options/docker-compose', { openCore: true }),
  baserow: s('bram2w/baserow', '0a4335c74e5b673591d2946da8997a5fb8f31133', 'Baserow', 'MIT', 'docker.io/baserow/baserow:3.0.0@sha256:091db03b9022f0edcd79ebe2fdc3eafd470f2bfaa3bf16b983a32a4ea7707d3e', 'https://baserow.io/docs/installation/install-with-docker-compose', { openCore: true }),
  chatwoot: s('chatwoot/chatwoot', '1cc353a082abacff0e193364b8e2c830fcd4cead', 'Chatwoot Community', 'MIT', 'docker.io/chatwoot/chatwoot:v4.20.3-ce@sha256:eda5a2836db540b421d9f6ab16b89d6d7efe60e8ebf9e8c7331cc13190a29013', 'https://developers.chatwoot.com/self-hosted/deployment/docker', { openCore: true }),
  saleor: s('saleor/saleor', '6cfb77430ddbc53f48dfd3462fbefaad4e8c3d45', 'Saleor', 'BSD-3-Clause', 'ghcr.io/saleor/saleor:3.22.0@sha256:899d76108ab2e93191d5dd2ff379fa4010661166de69f27d635a685ecbfa0d23', 'https://docs.saleor.io/setup/docker-compose'),
  wordpress: s('WordPress/WordPress', '7be93a9688cfcac7ea1c3ff00ad970ed8a47849b', 'WordPress', 'GPL-2.0', 'docker.io/library/wordpress:7.1.5-php8.4-apache@sha256:7aa67f566e296026d1c318fd052d8d32dca54382cf834a8083c147a5ecc53f23', 'https://hub.docker.com/_/wordpress'),
  woocommerce: s('woocommerce/woocommerce', '89153b67a27a0bcbf983d4ffd020a86f90e493ec', 'WooCommerce', 'GPL-3.0', 'docker.io/library/wordpress:7.1.5-php8.4-apache@sha256:7aa67f566e296026d1c318fd052d8d32dca54382cf834a8083c147a5ecc53f23', 'https://woocommerce.com/document/installing-uninstalling-woocommerce/', { licenseFile: 'plugins/woocommerce/license.txt' }),
  easyAppointments: s('alextselegidis/easyappointments', 'd30cba6d90772e3a76dcba358322e55746704339', 'Easy!Appointments', 'GPL-3.0', 'docker.io/alextselegidis/easyappointments:1.6.1@sha256:6d3a927dc16db11827018bcbc708e6ee7d4be7f577e5d0967e90a1b08b71e2e0', 'https://easyappointments.org/docs.html'),
  mautic: s('mautic/mautic', '47df39f68a045911d7b1e7fa3755fc7ecfeb501e', 'Mautic', 'GPL-3.0', 'docker.io/mautic/mautic:7.2.3-apache@sha256:8b1987db3f77c980f45b0b0ecf384ca0ef2a331ef26d979350f820f979aa639f', 'https://github.com/mautic/docker-mautic'),
  odoo: s('odoo/odoo', '552a6a3febf3d036b14196725fde9366c8686076', 'Odoo Community', 'LGPL-3.0', 'docker.io/library/odoo:19.0-20261203@sha256:bbd1adfd309c51fe0f37bb5393cd7af7daf4b0618abffefea7809659a33d73a0', 'https://hub.docker.com/_/odoo'),
  erpnext: s('frappe/erpnext', '76df2a3f07707d8741862b28f2dfa18078763580', 'ERPNext', 'GPL-3.0', 'docker.io/frappe/erpnext:v16.62.0@sha256:9126e46a87c021049d1a2db50c4725e22318861806fa02b8a9efc0567e37abf6', 'https://github.com/frappe/frappe_docker'),
  hrms: s('frappe/hrms', '5853ecbd9564134305cd8ea47323f2c273f4840a', 'Frappe HR', 'GPL-3.0', 'ghcr.io/frappe/hrms:v16.60.3@sha256:635e9df91cb3398e20a10736f6e4c539fe4bdc4a395ee308ba247851380c09b0', 'https://github.com/frappe/frappe_docker'),
  qloapps: s('QloApps/QloApps', 'e502b63f83a3b1d9d40caea4993a5fe817b96396', 'QloApps', 'OSL-3.0', 'docker.io/webkul/qloapps_docker:1.8.0@sha256:444e4231af5edc7e2cebd45be3e204de4bd426c621dad41e228dfb6b9147d981', 'https://github.com/webkul/qloapps_docker'),
  twenty: s('twentyhq/twenty', '10c2bc44c62dac9a6f1095143d83b33574494915', 'Twenty', 'AGPL-3.0', 'docker.io/twentycrm/twenty:v2.71.0@sha256:3659a3aff843cd007108a8b23b7b5d22a4acd7c8590c4d24e3d4d5faf854fe56', 'https://twenty.com/developers/section/self-hosting/docker-compose', { openCore: true }),
  documenso: s('documenso/documenso', 'd32d049165db230820465b4f566061ba8fa27012', 'Documenso', 'AGPL-3.0', 'docker.io/documenso/documenso:v2.22.0@sha256:f9976d2142d34ee89506e161b0a5ec859a0c327f3fe0a398b46d3941fc8dd35e', 'https://docs.documenso.com/developers/self-hosting/how-to'),
  formbricks: s('formbricks/formbricks', '2ea8fe973c5442e9aa0bb0c38c3f41eff3b6a5b5', 'Formbricks', 'AGPL-3.0', 'ghcr.io/formbricks/formbricks:6.2.7@sha256:a22854ff11a31fcc0115be0332ccb3adaa27d2b24dc0d1c527832ce341b06762', 'https://formbricks.com/docs/self-hosting/setup/docker', { openCore: true }),
  listmonk: s('knadh/listmonk', 'cfc9df58b134cfd04c69a17770bfaf3c9ffd0be2', 'listmonk', 'AGPL-3.0', 'docker.io/listmonk/listmonk:v6.2.0@sha256:f535d59e14991337a9f2d570273685378ae86b0d7698c3e00da444e3bc205286', 'https://listmonk.app/docs/installation/'),
  plausible: s('plausible/analytics', '8ace1f34f6ebc1d6257ffdc6f9e5a16b6728045c', 'Plausible Community Edition', 'AGPL-3.0', 'ghcr.io/plausible/community-edition:v3.2.2@sha256:f92a0d7f608187ae6163fb9a033281d0a0c1d4fcb895205676432eff82c9aec4', 'https://github.com/plausible/community-edition'),
  pretix: s('pretix/pretix', '2d803d554cd97f021cb724a20f78f5ec0167890a', 'pretix', 'AGPL-3.0', 'docker.io/pretix/standalone:2026.10.0@sha256:72e5681ab02084cd21d812065497607467bb04207c3704c8ae731f1e0e80dbe7', 'https://docs.pretix.eu/self-hosting/installation/docker_smallscale/'),
  rallly: s('lukevella/rallly', 'cd421e293da1773ae23a7048f45da1c18ca37904', 'Rallly', 'AGPL-3.0', 'docker.io/lukevella/rallly:4.17.3@sha256:2cceadbfb1f6230ae90dcdbbe34e7f7cb38bdb0791f02c266ea4b807dde5d0b9', 'https://support.rallly.co/self-hosting/introduction'),
  zammad: s('zammad/zammad', '61aa8235002ceed93e003dc0ea90e6cbc19bc934', 'Zammad', 'AGPL-3.0', 'ghcr.io/zammad/zammad:7.3.1@sha256:f3029a702cf789fbcf672aec61142e775e006500ac8e65026f5498eba9d3524f', 'https://docs.zammad.org/en/latest/install/docker-compose.html'),
  kimai: s('kimai/kimai', '0d6c7a38d53b98bea4bcf61ce47d2335ab40ba9b', 'Kimai', 'AGPL-3.0', 'docker.io/kimai/kimai2:2.74.0@sha256:66538f228da652fb14ae5ec4046af76472200acc10c4c1825cf5cba4a3607a2b', 'https://www.kimai.org/documentation/docker-compose.html'),
  snipeIt: s('grokability/snipe-it', 'e808f09364e097d74f851f85cfbb0a925ee3bea6', 'Snipe-IT', 'AGPL-3.0', 'docker.io/snipe/snipe-it:v8.8.6@sha256:9a97631866cf9afb08c041a50d9ec3b6e3fd9f369959a9f6bba3cf08931de889', 'https://snipe-it.readme.io/docs/docker'),
  frappeLms: s('frappe/lms', '5c91ba5af38009382de18768daccd3b428094702', 'Frappe Learning', 'AGPL-3.0', 'ghcr.io/frappe/lms:v16.6.0@sha256:41b15cbad574c671b8b80d0b53ac0554460d7d113946f14edcd403568195c429', 'https://github.com/frappe/frappe_docker'),
  metabase: s('metabase/metabase', '3c8934085aa07fd8a201ec56530d302973c4ccb8', 'Metabase Open Source', 'AGPL-3.0', 'docker.io/metabase/metabase:v0.65.9@sha256:9415620be2ef5d586fb0e3f09ed4c1253ed8ee72e264afd1a97aa606a0a7fd9c', 'https://www.metabase.com/docs/latest/installation-and-operation/running-metabase-on-docker', { openCore: true }),
  nextcloud: s('nextcloud/server', '490f0929fe1353e5bf8281d96879e7ee7b35be80', 'Nextcloud', 'AGPL-3.0', 'docker.io/library/nextcloud:35.0.3-apache@sha256:8b59ac6b521409e84ae084429f1cc9e4b381aa39d836ac38f7a03e9fb913fd9f', 'https://github.com/nextcloud/docker'),
  vaultwarden: s('dani-garcia/vaultwarden', 'c7eaee127f2b609ae20442a187f34c8a97375915', 'Vaultwarden', 'AGPL-3.0', 'docker.io/vaultwarden/server:1.37.5@sha256:4fe17f415f90087377d37c755e0ea3cf189dcc6794e49cdd2a9adbb4937d9e1f', 'https://github.com/dani-garcia/vaultwarden/wiki'),
  paperless: s('paperless-ngx/paperless-ngx', 'e52d70fb61ec444e7f0ed546ba587f69ba4118de', 'Paperless-ngx', 'GPL-3.0', 'ghcr.io/paperless-ngx/paperless-ngx:3.5.1@sha256:8508853b8a0f8394074260957d0be186c8c64f346973b24a7583de4580f306b9', 'https://docs.paperless-ngx.com/setup/'),
  mattermost: s('mattermost/mattermost', '03b8b61cd225820cd431357ea938687f7d109deb', 'Mattermost Team Edition', 'MIT', 'docker.io/mattermost/mattermost-team-edition:11.11.5@sha256:d12e6429a818e0ba4b5350364ab998a2d9786217a2d5808914c32aedbe79790a', 'https://docs.mattermost.com/deployment-guide/server/deploy-containers.html', { openCore: true }),
  docmost: s('docmost/docmost', 'b1008701d2902a4189f411e274a337f600aee8fe', 'Docmost', 'AGPL-3.0', 'docker.io/docmost/docmost:0.98.1@sha256:8c3a61ab7a70e8101d2b851790cc17fc71b7eb394318e88ccce32d0782e9212c', 'https://docmost.com/docs/installation', { openCore: true }),
  invoiceshelf: s('InvoiceShelf/InvoiceShelf', 'b17289bfec3d820d47489541c5bb6a3b693d61c7', 'InvoiceShelf', 'AGPL-3.0', 'docker.io/invoiceshelf/invoiceshelf:2.4.9@sha256:d5675a24dba1ebf43ae4cdccb964d5d7599af5601feb96b7acea874dbfdd753f', 'https://docs.invoiceshelf.com/'),
  gitea: s('go-gitea/gitea', '211fbda2d6ffec6e93114cb63e586dad79dd0f60', 'Gitea', 'MIT', 'docker.io/gitea/gitea:28.4.0@sha256:aa90e8f00b755b0d665214ab9c14447ea44d3190dbe6b6d0cb46cd9c4f55d309', 'https://docs.gitea.com/installation/install-with-docker'),
} satisfies Record<string, Src>);
export type SelfHostSourceKey = keyof typeof SELFHOST_SOURCES;

/** The shelves inside Self-hosted apps, in picker order. */
export const SELFHOST_GROUPS = [
  { id: 'sell', label: 'Booking and selling' },
  { id: 'marketing', label: 'Marketing and analytics' },
  { id: 'team', label: 'Team and office' },
  { id: 'support', label: 'Customers and support' },
  { id: 'ops', label: 'Operations and stock' },
] as const;
export type SelfHostGroupId = typeof SELFHOST_GROUPS[number]['id'];

export const SELFHOST_KIT_IDS = [
  'booking_app', 'appointments_app', 'group_poll', 'headless_store', 'wordpress_site', 'woo_store', 'hotel_booking', 'ticketing_app', 'invoicing_app',
  'site_analytics', 'plausible_analytics', 'membership_site', 'email_newsletter', 'marketing_automation', 'short_links', 'surveys_app', 'bi_dashboards',
  'team_wiki', 'docs_wiki', 'file_cloud', 'password_vault', 'document_archive', 'team_chat', 'time_tracking', 'hr_app', 'database_app', 'app_builder',
  'automation_app', 'git_hosting', 'course_platform',
  'support_inbox', 'helpdesk', 'crm_full', 'esign_app',
  'inventory_app', 'asset_tracking', 'business_suite', 'erp_app', 'uptime_monitor',
] as const;
export type SelfHostKitId = typeof SELFHOST_KIT_IDS[number];

export interface SelfHostKitSpec {
  id: SelfHostKitId;
  src: SelfHostSourceKey;
  group: SelfHostGroupId;
  title: string;
  blurb: string;
  project: string;
  /** Memory the app wants on its server, said up front. */
  ram: string;
  /** What runs beside the app, for the stack line. */
  with: string;
  /** The app-specific setup, one or two tasks. */
  configure: readonly { title: string; body: string }[];
  launch: string;
  /** Anything the client pays for or signs up to besides the server and an email sender. */
  extra?: string;
}

const MAIL = 'Connect the client\'s email sender (SMTP from their provider, or Postmark/Resend) so invites and resets arrive; send a test.';

export const SELFHOST_KITS: readonly SelfHostKitSpec[] = [
  // Booking and selling
  { id: 'booking_app', src: 'calcom', group: 'sell', title: 'Online booking (Cal.com)', blurb: 'The client\'s own booking pages: services, team calendars, reminders and payments.', project: 'Online booking', ram: '2 GB', with: 'Postgres',
    configure: [{ title: 'Event types and calendars', body: 'Make the client\'s event types (length, buffer, questions), connect each person\'s Google or Outlook calendar, and set working hours. ' + MAIL }],
    launch: 'Book, reschedule and cancel one real appointment end to end.' },
  { id: 'appointments_app', src: 'easyAppointments', group: 'sell', title: 'Appointments for a small office', blurb: 'Simple appointment booking for a clinic, salon or office, with staff and services.', project: 'Appointment booking', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Services, staff and hours', body: 'Add the services with prices and lengths, each staff member with their hours, and the booking rules. Collect only name, phone and email: no health details. ' + MAIL }],
    launch: 'Book one appointment as a customer and confirm the staff member gets it.' },
  { id: 'group_poll', src: 'rallly', group: 'sell', title: 'Group scheduling polls', blurb: 'Find a time that works for everyone: a branded poll with no ads.', project: 'Scheduling polls', ram: '1 GB', with: 'Postgres',
    configure: [{ title: 'Branding and sign-in', body: 'Set the name, logo and colors, decide who may create polls (the client\'s email domain), and ' + MAIL.toLowerCase() }],
    launch: 'Run one real poll with three people.' },
  { id: 'headless_store', src: 'saleor', group: 'sell', title: 'Store for a big catalog', blurb: 'Headless commerce for thousands of products: variants, warehouses, channels and an admin dashboard.', project: 'Online store', ram: '4 GB', with: 'Postgres, Redis, dashboard',
    configure: [{ title: 'Catalog, taxes and payments', body: 'Import products (CSV), set channels, warehouses, shipping zones and taxes, and connect the client\'s Stripe. Keys go in the project vault and APP_ENV.' },
      { title: 'Storefront', body: 'Connect a storefront (Saleor\'s Next.js storefront or the client\'s own) to the API and brand it from the brand kit.' }],
    launch: 'Place one real order and refund it.', extra: 'Stripe' },
  { id: 'wordpress_site', src: 'wordpress', group: 'sell', title: 'WordPress site', blurb: 'Classic WordPress on the client\'s own server, with a theme, the plugins they need and backups.', project: 'WordPress site', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Theme, plugins and pages', body: 'Install a maintained theme, only the plugins the site needs (security, forms, SEO, caching), and build the pages from the brand kit. Turn on automatic minor updates.' }],
    launch: 'Admin uses 2FA; xmlrpc is off; a restore from backup works.' },
  { id: 'woo_store', src: 'woocommerce', group: 'sell', title: 'WooCommerce store', blurb: 'A WordPress store with products, cart, checkout and the client\'s payments.', project: 'WooCommerce store', ram: '2 GB', with: 'WordPress, MySQL',
    configure: [{ title: 'Store setup', body: 'Install WooCommerce 11.3.1, the version this kit checks, with WP-CLI (`wp plugin install woocommerce --version=11.3.1 --activate`), never the latest from the dashboard, and turn off plugin auto-updates so it only changes through the update plan. Then add products, shipping zones and taxes, and connect the client\'s Stripe or PayPal. Keys go in the project vault.' }],
    launch: 'Place one real order and refund it; order emails arrive.', extra: 'Stripe or PayPal' },
  { id: 'hotel_booking', src: 'qloapps', group: 'sell', title: 'Hotel booking engine', blurb: 'Rooms, rates and availability with direct online booking for a small hotel or B&B.', project: 'Hotel booking', ram: '2 GB', with: 'MySQL',
    configure: [{ title: 'Rooms, rates and payments', body: 'Add room types, photos, seasonal rates and the cancellation policy, and connect the client\'s payment provider.' }],
    launch: 'Book and cancel one stay end to end.', extra: 'A payment provider' },
  { id: 'ticketing_app', src: 'pretix', group: 'sell', title: 'Event tickets', blurb: 'Sell tickets with seating, discount codes, check-in on a phone and invoices.', project: 'Event tickets', ram: '2 GB', with: 'Postgres, Redis',
    configure: [{ title: 'Event, tickets and payments', body: 'Create the event, ticket types, quotas and codes, connect the client\'s Stripe, and set up the check-in app. ' + MAIL }],
    launch: 'Buy one ticket and scan it at check-in.', extra: 'Stripe' },
  { id: 'invoicing_app', src: 'invoiceshelf', group: 'sell', title: 'Invoicing and estimates', blurb: 'Estimates, invoices, payments and expenses for a small business, on its own server.', project: 'Invoicing', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Company, taxes and templates', body: 'Set the company details, tax rates, invoice numbering and the template with the client\'s logo. ' + MAIL }],
    launch: 'Send one estimate, turn it into an invoice and record a payment.' },
  // Marketing and analytics
  { id: 'site_analytics', src: 'umami', group: 'marketing', title: 'Privacy-friendly site analytics', blurb: 'Simple visitor stats with no cookie banner needed, owned by the client.', project: 'Site analytics', ram: '1 GB', with: 'Postgres',
    configure: [{ title: 'Add the sites', body: 'Add each client site, put the tracking script on them (one PR per site repo), and make a share link for the client.' }],
    launch: 'A visit shows up within a minute.' },
  { id: 'plausible_analytics', src: 'plausible', group: 'marketing', title: 'Site analytics (Plausible)', blurb: 'Plausible\'s clean dashboard and goals, self-hosted with no visitor cookies.', project: 'Plausible analytics', ram: '2 GB', with: 'Postgres, ClickHouse',
    configure: [{ title: 'Sites and goals', body: 'Add the sites, the tracking script, and goals for signups and purchases. ' + MAIL }],
    launch: 'A visit and one goal show up.' },
  { id: 'membership_site', src: 'ghost', group: 'marketing', title: 'Newsletter and paid membership', blurb: 'A Ghost publication with free and paid members, newsletters and a members-only area.', project: 'Membership site', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Design, tiers and email', body: 'Pick and brand a theme, set free and paid tiers, connect the client\'s Stripe, and connect Mailgun for bulk newsletters (Ghost needs it). Keys go in the project vault.' }],
    launch: 'Sign up as a paid member and receive one newsletter.', extra: 'Stripe and Mailgun' },
  { id: 'email_newsletter', src: 'listmonk', group: 'marketing', title: 'Email newsletter', blurb: 'Lists, sign-up forms, campaigns and stats, sending through the client\'s email provider.', project: 'Email newsletter', ram: '1 GB', with: 'Postgres',
    configure: [{ title: 'Lists, forms and sending', body: 'Import the lists (with consent), add the sign-up form to the site, connect the client\'s bulk sender (SES, Postmark or similar), and set up SPF, DKIM and DMARC.' }],
    launch: 'Send one test campaign; unsubscribe works.', extra: 'A bulk email sender' },
  { id: 'marketing_automation', src: 'mautic', group: 'marketing', title: 'Marketing automation', blurb: 'Contacts, segments, email journeys and landing pages, without a monthly SaaS bill.', project: 'Marketing automation', ram: '2 GB', with: 'MySQL, cron',
    configure: [{ title: 'Tracking, segments and a first journey', body: 'Add the tracking script, make segments, connect the email sender (with SPF and DKIM), and build one welcome journey with the client.' }],
    launch: 'A test contact walks through the whole journey.', extra: 'A bulk email sender' },
  { id: 'short_links', src: 'shlink', group: 'marketing', title: 'Branded short links', blurb: 'go.client.com links with QR codes and click stats.', project: 'Short links', ram: '512 MB', with: 'Postgres',
    configure: [{ title: 'Domain and the web client', body: 'Point the short domain at the server, set up the Shlink web client for the team, and make an API key for the client\'s tools (in the vault).' }],
    launch: 'A short link and its QR code both redirect and count the click.' },
  { id: 'surveys_app', src: 'formbricks', group: 'marketing', title: 'Surveys and feedback forms', blurb: 'Surveys by link, on the site or in the app, with results the client owns.', project: 'Surveys', ram: '2 GB', with: 'Postgres, Redis',
    configure: [{ title: 'First survey', body: 'Brand the surveys, build the first one with the client, and put it on the site or in the app. ' + MAIL }],
    launch: 'Ten test responses land and export.' },
  { id: 'bi_dashboards', src: 'metabase', group: 'marketing', title: 'Business dashboards', blurb: 'Charts and dashboards on the client\'s own data, shared with their team.', project: 'Business dashboards', ram: '2 GB', with: 'Postgres',
    configure: [{ title: 'Data and first dashboards', body: 'Connect the client\'s database with a read-only user, build three dashboards they asked for, and set who can see what.' }],
    launch: 'The client opens each dashboard with their own account.' },
  // Team and office
  { id: 'team_wiki', src: 'bookstack', group: 'team', title: 'Team wiki', blurb: 'Shelves, books and pages for how the business works, with search and permissions.', project: 'Team wiki', ram: '1 GB', with: 'MariaDB',
    configure: [{ title: 'Structure and people', body: 'Set up shelves for each team, roles and permissions, and invite the staff. ' + MAIL }],
    launch: 'Search finds a page; a staff account sees only its shelves.' },
  { id: 'docs_wiki', src: 'docmost', group: 'team', title: 'Docs and notes', blurb: 'Spaces, pages and real-time editing that the whole team writes in, on the client\'s own server.', project: 'Team docs', ram: '1 GB', with: 'Postgres, Redis',
    configure: [{ title: 'Spaces and people', body: 'Make a space per team, import existing docs (Markdown or HTML exports from the old tool), and invite the staff. ' + MAIL }],
    launch: 'Two people edit one page at the same time.' },
  { id: 'file_cloud', src: 'nextcloud', group: 'team', title: 'Files, calendar and contacts', blurb: 'The client\'s own file cloud: files, sharing, calendar and contacts.', project: 'File cloud', ram: '2 GB', with: 'Postgres, Redis, cron',
    configure: [{ title: 'Storage, apps and people', body: 'Put data on a volume with room to grow, turn on only the apps needed (Files, Calendar, Contacts), set quotas, and invite the staff. Run the admin security check until it is clean.' }],
    launch: 'Desktop and phone sync work; a share link expires.' },
  { id: 'password_vault', src: 'vaultwarden', group: 'team', title: 'Team password vault', blurb: 'Shared passwords for the team, used with the Bitwarden apps on every device.', project: 'Password vault', ram: '512 MB', with: 'nothing else',
    configure: [{ title: 'Lock it down', body: 'Set an admin token (Argon2 hash), turn off open sign-ups, invite the staff, and require 2FA. ' + MAIL }],
    launch: 'Sign-ups are closed; backups are encrypted and a restore works.' },
  { id: 'document_archive', src: 'paperless', group: 'team', title: 'Paperless document archive', blurb: 'Scan receipts, letters and contracts; they get read, tagged and become searchable.', project: 'Document archive', ram: '2 GB', with: 'Postgres, Redis',
    configure: [{ title: 'Inbox, tags and rules', body: 'Set up the scan inbox (a folder or an email account), tags, correspondents and matching rules with the client.' }],
    launch: 'A scanned receipt is read, tagged and found by search.' },
  { id: 'team_chat', src: 'mattermost', group: 'team', title: 'Team chat', blurb: 'Channels and direct messages on the client\'s own server, with phone apps.', project: 'Team chat', ram: '2 GB', with: 'Postgres',
    configure: [{ title: 'Teams, channels and people', body: 'Make the team and its channels, set retention, invite the staff, and connect the phone apps. ' + MAIL }],
    launch: 'A phone gets a push notification.' },
  { id: 'time_tracking', src: 'kimai', group: 'team', title: 'Staff time tracking', blurb: 'Timesheets by customer and project, with reports and invoices.', project: 'Time tracking', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Customers, projects and rates', body: 'Add customers, projects, activities and hourly rates, and invite the staff with the right roles.' }],
    launch: 'A week of test entries turns into a correct report.' },
  { id: 'hr_app', src: 'hrms', group: 'team', title: 'HR and payroll', blurb: 'Employees, leave, attendance, expenses and payroll in one place.', project: 'HR app', ram: '4 GB', with: 'MariaDB, Redis',
    configure: [{ title: 'Company, leave and payroll', body: 'Set up the company, departments, leave types and holidays, then payroll components with the client\'s accountant. Staff data is private: limit roles tightly.' }],
    launch: 'A leave request is approved; a test payslip is right.' },
  { id: 'database_app', src: 'baserow', group: 'team', title: 'Shared database', blurb: 'Spreadsheet-like tables with forms, views and an API, for teams that outgrew spreadsheets.', project: 'Shared database', ram: '2 GB', with: 'built in',
    configure: [{ title: 'Tables and forms', body: 'Import the client\'s spreadsheets, set field types and views, and build the forms they fill in. ' + MAIL }],
    launch: 'A form entry lands in the right table.' },
  { id: 'app_builder', src: 'appsmith', group: 'team', title: 'Internal apps builder', blurb: 'Drag-and-drop admin screens on the client\'s databases and APIs.', project: 'Internal apps', ram: '4 GB', with: 'built in',
    configure: [{ title: 'Data and first app', body: 'Connect the client\'s data with least-privilege users and build the first internal app they asked for.' }],
    launch: 'A staff account can use the app but not edit it.' },
  { id: 'automation_app', src: 'activepieces', group: 'team', title: 'Workflow automation', blurb: 'Automatic flows between the client\'s apps, without per-task pricing.', project: 'Automations', ram: '2 GB', with: 'Postgres, Redis',
    configure: [{ title: 'First flows', body: 'Build the three flows the client wants most. Each connection\'s keys stay inside the app; never in the repo.' }],
    launch: 'Each flow runs once with real data.' },
  { id: 'git_hosting', src: 'gitea', group: 'team', title: 'Private Git hosting', blurb: 'Repos, issues and code reviews on the client\'s own server.', project: 'Git hosting', ram: '1 GB', with: 'Postgres',
    configure: [{ title: 'Organisation and access', body: 'Make the organization and teams, turn off open sign-up, require 2FA, and set up SSH on its own port.' }],
    launch: 'Push and pull over SSH and HTTPS.' },
  { id: 'course_platform', src: 'frappeLms', group: 'team', title: 'Course platform', blurb: 'Courses with lessons, quizzes and certificates for customers or staff training.', project: 'Courses', ram: '4 GB', with: 'MariaDB, Redis',
    configure: [{ title: 'First course', body: 'Brand the portal, build the first course with the client (lessons, quiz, certificate), and set who can enrol. ' + MAIL }],
    launch: 'A learner finishes the course and gets the certificate.' },
  // Customers and support
  { id: 'support_inbox', src: 'chatwoot', group: 'support', title: 'Live chat and support inbox', blurb: 'Website chat, email and social messages in one shared inbox for the team.', project: 'Support inbox', ram: '4 GB', with: 'Postgres, Redis, Sidekiq',
    configure: [{ title: 'Inboxes and team', body: 'Add the website chat widget (one PR to the site repo), the support email inbox, canned replies and the team. ' + MAIL }],
    launch: 'A chat from the site and an email both land and get answered.' },
  { id: 'helpdesk', src: 'zammad', group: 'support', title: 'Helpdesk ticketing', blurb: 'Tickets from email, chat and phone notes, with SLAs and a help center.', project: 'Helpdesk', ram: '4 GB', with: 'Postgres, Elasticsearch, Redis',
    configure: [{ title: 'Channels, groups and SLAs', body: 'Connect the support email, make groups and SLAs, and write the first help center articles with the client.' }],
    launch: 'A test email becomes a ticket and the reply arrives.' },
  { id: 'crm_full', src: 'twenty', group: 'support', title: 'CRM (full)', blurb: 'People, companies, deals and email sync, sized for a small team.', project: 'CRM', ram: '2 GB', with: 'Postgres, Redis, worker',
    configure: [{ title: 'Pipeline and data', body: 'Set the deal stages and fields with the client, import contacts (CSV), and connect each person\'s email and calendar.' }],
    launch: 'A deal moves through every stage.' },
  { id: 'esign_app', src: 'documenso', group: 'support', title: 'E-signature for contracts', blurb: 'Send contracts to sign online, on the client\'s own server.', project: 'E-signature', ram: '1 GB', with: 'Postgres',
    configure: [{ title: 'Signing certificate and templates', body: 'Make the signing certificate (kept in the vault, never the repo), brand the emails, and set up the client\'s contract templates. ' + MAIL }],
    launch: 'Sign one test contract from two devices; the signed PDF verifies.' },
  // Operations and stock
  { id: 'inventory_app', src: 'inventree', group: 'ops', title: 'Inventory and parts', blurb: 'Parts, stock locations, suppliers, purchase orders and barcodes.', project: 'Inventory', ram: '2 GB', with: 'Postgres, Redis',
    configure: [{ title: 'Parts, locations and labels', body: 'Import the parts list, set stock locations and suppliers, and print the first barcode labels.' }],
    launch: 'Receive a purchase order and scan the stock in.' },
  { id: 'asset_tracking', src: 'snipeIt', group: 'ops', title: 'Equipment and asset tracking', blurb: 'Who has which laptop, tool or license, with check-out and audits.', project: 'Asset tracking', ram: '1 GB', with: 'MySQL',
    configure: [{ title: 'Assets and people', body: 'Import assets (CSV), set categories and locations, invite the staff, and print asset tags. ' + MAIL }],
    launch: 'Check one asset out and back in.' },
  { id: 'business_suite', src: 'odoo', group: 'ops', title: 'Business suite (Odoo)', blurb: 'Sales, stock, invoicing and a website in one system, Community edition.', project: 'Odoo', ram: '4 GB', with: 'Postgres',
    configure: [{ title: 'Apps and company', body: 'Install only the Community apps the client needs, set the company, taxes and currencies with their accountant, and import customers and products.' }],
    launch: 'A quote becomes an order, a delivery and an invoice.' },
  { id: 'erp_app', src: 'erpnext', group: 'ops', title: 'ERP for small manufacturers', blurb: 'Stock, manufacturing, buying, selling and accounts for a small factory or wholesaler.', project: 'ERPNext', ram: '4 GB', with: 'MariaDB, Redis',
    configure: [{ title: 'Company setup', body: 'Run the setup wizard with the client\'s accountant: chart of accounts, warehouses, items and BOMs. Import opening stock.' }],
    launch: 'A work order uses stock and posts the right accounts.' },
  { id: 'uptime_monitor', src: 'uptimeKuma', group: 'ops', title: 'Uptime monitoring', blurb: 'Watch the client\'s sites and services, with alerts and a status page.', project: 'Uptime monitor', ram: '512 MB', with: 'nothing else',
    configure: [{ title: 'Monitors and alerts', body: 'Add each site, API and certificate expiry, connect alerts (email, Slack or Discord), and publish a status page.' }],
    launch: 'Stopping a test service sends an alert.' },
];
