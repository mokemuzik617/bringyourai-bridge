/**
 * Local business kits: one per kind of local business an agency builds for, each on the AstroWind website kit with
 * its own pages, copy notes and launch check. Plain data here; agency.ts turns each into a full kit (setup, client,
 * these pages, deploy, launch). The picker shows them under "Local business".
 */
export const LOCAL_KIT_IDS = [
  'salon_site', 'contractor_site', 'dental_site', 'law_site', 'accounting_site', 'realtor_site', 'gym_site', 'yoga_site',
  'auto_site', 'cleaning_site', 'landscaping_site', 'pet_site', 'wedding_photo_site', 'venue_site', 'church_site',
  'tutoring_site', 'daycare_site', 'hotel_site', 'food_truck_site', 'brewery_site', 'coach_site', 'therapist_site',
  'band_site', 'author_site', 'podcast_site', 'multi_location_site', 'architect_site', 'advisor_site', 'physio_site',
  'waitlist_site', 'florist_site',
] as const;
export type LocalKitId = typeof LOCAL_KIT_IDS[number];

/** Smaller shelves inside Local business, so nobody scrolls 30 cards. Shown in this order. */
export const LOCAL_GROUPS = [
  { id: 'health', label: 'Health, beauty and fitness' },
  { id: 'home', label: 'Home and auto services' },
  { id: 'pro', label: 'Professional services' },
  { id: 'hospitality', label: 'Food, drink, shops and events' },
  { id: 'community', label: 'Community and education' },
  { id: 'creators', label: 'Creators' },
  { id: 'growth', label: 'Launch and growth' },
] as const;
export type LocalGroupId = typeof LOCAL_GROUPS[number]['id'];

export interface LocalKitSpec {
  id: LocalKitId;
  group: LocalGroupId;
  title: string;
  blurb: string;
  /** Prefill for "What are you building?". */
  project: string;
  /** The kit's own pages, built after setup and before deploy. */
  pages: { title: string; body: string }[];
  /** Added to the launch check task. */
  launch: string;
  /** Brand kit notes. */
  notes: string;
  /** Paid accounts the client brings, said up front. */
  keys?: string;
}

const FORM = 'into the project\'s Client inbox link (Project tools › Client inbox) so requests land in Triage';
const EMBED = (what: string) => `Link or embed the client's own ${what}. Do not build it.`;

export const LOCAL_KITS: readonly LocalKitSpec[] = Object.freeze([
  { id: 'salon_site', group: 'health', title: 'Salon, spa or barber', blurb: 'Services with prices, the team, photos of the work and a book-now button on every page.', project: 'Salon site',
    pages: [
      { title: 'Home and services with prices', body: 'A home page with one strong photo and a book-now button, and a services page grouped by type with prices and times exactly as the client sent them.' },
      { title: 'Team and gallery', body: 'A team page with each stylist or therapist and what they do best, and a gallery of real work with alt text.' },
      { title: 'Booking and contact', body: `${EMBED('booking tool (Square, Fresha, Vagaro or similar)')} A contact form ${FORM}, hours and a map.` },
    ], launch: 'Check every price and the book-now link against what the client sent.', notes: 'Salon. Book-now button and hours on every page.' },
  { id: 'contractor_site', group: 'home', title: 'Contractor or home services', blurb: 'Services, service areas, reviews and a quote form for a plumber, electrician, roofer or HVAC company.', project: 'Contractor site',
    pages: [
      { title: 'Home and services', body: 'A home page with the phone number large at the top, and one page per main service with what is included and common questions.' },
      { title: 'Service areas and reviews', body: 'A service areas page listing the towns the client covers, and real reviews the client can show. License and insurance numbers if they have them.' },
      { title: 'Quote request form', body: `A short quote form (service, address, photos optional, best time to call) ${FORM}. Click-to-call on phones.` },
    ], launch: 'Check the phone number is tappable and the same on every page.', notes: 'Home services. Phone number and service area on every page.' },
  { id: 'dental_site', group: 'health', title: 'Dental or medical practice', blurb: 'Services, providers, insurance taken and new-patient forms, with booking up front.', project: 'Practice site',
    pages: [
      { title: 'Home, services and providers', body: 'A home page with booking and the phone number, a services page, and a page per provider with a photo and short bio.' },
      { title: 'New patients and insurance', body: 'What to expect on the first visit, insurance plans accepted, payment options, and forms to download. Never collect health details in a site form.' },
      { title: 'Booking and contact', body: `${EMBED('patient booking tool')} A general contact form ${FORM} that says not to send medical details.` },
    ], launch: 'Check no form asks for health information.', notes: 'Medical practice. Calm and clear. Phone and booking on every page.' },
  { id: 'law_site', group: 'pro', title: 'Law firm', blurb: 'Practice areas, attorney profiles and a consultation request, written in plain language.', project: 'Law firm site',
    pages: [
      { title: 'Home and practice areas', body: 'A home page that says who the firm helps, and one page per practice area in plain language with common questions.' },
      { title: 'Attorneys and results', body: 'A page per attorney with bar admissions and education. Case results only if the client approves each one, with the disclaimer their state requires.' },
      { title: 'Consultation request', body: `A consultation form ${FORM}, with a note that sending it does not create an attorney-client relationship.` },
    ], launch: 'Check the disclaimer the client\'s state bar requires is on every page.', notes: 'Law firm. Plain words, no promises of results.' },
  { id: 'accounting_site', group: 'pro', title: 'Accounting or bookkeeping firm', blurb: 'Services, who they help, tax deadlines and a secure way to start working together.', project: 'Accounting firm site',
    pages: [
      { title: 'Home and services', body: 'A home page that names who the firm serves, and services for bookkeeping, tax and payroll with starting prices if the client shares them.' },
      { title: 'Deadlines and resources', body: 'A page of key tax dates the client can update each year, and short guides they want to share.' },
      { title: 'Get started and client portal link', body: `A get-started form ${FORM}. Link to the client's own document portal for files; never upload financial documents through this site.` },
    ], launch: 'Check the deadline dates are this year\'s.', notes: 'Accounting firm. Trustworthy and exact.' },
  { id: 'realtor_site', group: 'pro', title: 'Real estate agent', blurb: 'Featured listings, neighborhood guides, a home valuation form and the agent\'s story.', project: 'Real estate site',
    pages: [
      { title: 'Home and featured listings', body: 'A home page with the agent\'s photo and a few featured listings from one data file the client edits. Link full search to their brokerage or IDX tool.' },
      { title: 'Neighborhood guides', body: 'One page per neighborhood the agent works: what it is like, schools, prices in words the client approves.' },
      { title: 'Home valuation and contact', body: `A what-is-my-home-worth form and a contact form, both ${FORM}. Brokerage name and license on every page.` },
    ], launch: 'Check the brokerage name and license number on every page.', notes: 'Real estate. Agent photo and phone on every page.' },
  { id: 'gym_site', group: 'health', title: 'Gym or fitness studio', blurb: 'Classes, the schedule, coaches, membership prices and a free trial sign-up.', project: 'Gym site',
    pages: [
      { title: 'Home, classes and coaches', body: 'A home page with the trial offer, a page per class type, and the coaches with their specialties.' },
      { title: 'Schedule and pricing', body: `${EMBED('class schedule tool (Mindbody, Glofox or similar)')} A pricing page with the plans as the client sent them.` },
      { title: 'Free trial sign-up', body: `A trial form ${FORM}, with what to bring and where to park.` },
    ], launch: 'Check the schedule embed loads on a phone.', notes: 'Gym. Energetic but plain. Trial offer on every page.' },
  { id: 'yoga_site', group: 'health', title: 'Yoga or pilates studio', blurb: 'Class types, teachers, a schedule, intro offers and workshops.', project: 'Studio site',
    pages: [
      { title: 'Home and class types', body: 'A home page with the intro offer, and a page explaining each class type and level for beginners.' },
      { title: 'Teachers, schedule and workshops', body: `Teacher bios and workshops from one data file. ${EMBED('class booking tool')}` },
      { title: 'New students and contact', body: `What to bring, what to expect, and a contact form ${FORM}.` },
    ], launch: 'Check the intro offer price matches the booking tool.', notes: 'Studio. Calm and welcoming.' },
  { id: 'auto_site', group: 'home', title: 'Auto repair or detailing', blurb: 'Services, prices or estimates, reviews and an appointment request.', project: 'Auto shop site',
    pages: [
      { title: 'Home and services', body: 'A home page with the phone, hours and address, and a services page (repairs or detailing packages) with prices if the client shares them.' },
      { title: 'Reviews and why us', body: 'Real reviews, certifications, warranty terms the client offers, and photos of the shop.' },
      { title: 'Appointment request', body: `A request form (vehicle, service, preferred day) ${FORM}. Click-to-call on phones.` },
    ], launch: 'Check hours and the address match the client\'s Google listing.', notes: 'Auto shop. Phone, hours and address on every page.' },
  { id: 'cleaning_site', group: 'home', title: 'Cleaning service', blurb: 'Home or office cleaning packages, areas served, a checklist of what is included and a quote form.', project: 'Cleaning service site',
    pages: [
      { title: 'Home and packages', body: 'A home page with the main offer, and packages (standard, deep, move-out, office) with what each includes.' },
      { title: 'Areas served and trust', body: 'Areas served, insured and bonded details, and real reviews.' },
      { title: 'Quote form', body: `A quote form (home size, type of clean, how often) ${FORM}.` },
    ], launch: 'Check the quote form arrives in Triage with every field.', notes: 'Cleaning service. Clear, friendly, trustworthy.' },
  { id: 'landscaping_site', group: 'home', title: 'Landscaping and lawn care', blurb: 'Services, seasonal plans, a project gallery and a free estimate form.', project: 'Landscaping site',
    pages: [
      { title: 'Home and services', body: 'A home page with before-and-after photos, and services for lawn care, design and snow removal if offered.' },
      { title: 'Seasonal plans and gallery', body: 'Seasonal maintenance plans as the client prices them, and a gallery of finished projects.' },
      { title: 'Free estimate', body: `An estimate form (address, service, photos optional) ${FORM}.` },
    ], launch: 'Check the before-and-after photos have alt text.', notes: 'Landscaping. Show the work.' },
  { id: 'pet_site', group: 'home', title: 'Pet grooming or vet clinic', blurb: 'Services, prices, the team, new-client info and appointment booking.', project: 'Pet care site',
    pages: [
      { title: 'Home and services', body: 'A home page with booking up front, and services with prices (grooming) or care offered (clinic).' },
      { title: 'Team and new clients', body: 'The team, what to bring the first time, vaccine rules, and emergency info for a clinic.' },
      { title: 'Booking and contact', body: `${EMBED('booking tool')} A contact form ${FORM}.` },
    ], launch: 'Check emergency info is on every page for a clinic.', notes: 'Pet care. Warm and practical.' },
  { id: 'wedding_photo_site', group: 'hospitality', title: 'Wedding photographer', blurb: 'Galleries of real weddings, packages, the photographer\'s story and an inquiry form with the date.', project: 'Photographer site',
    pages: [
      { title: 'Home and featured weddings', body: 'A home page that leads with the best photos, and one gallery page per featured wedding. Images sized for the web, with alt text.' },
      { title: 'Packages and about', body: 'Packages with starting prices if the client shares them, what is included, and an about page with a photo.' },
      { title: 'Inquiry form', body: `An inquiry form (date, venue, guest count) ${FORM}.` },
    ], launch: 'Check galleries load fast on a phone over 4G.', notes: 'Photographer. Photos lead, words stay short.' },
  { id: 'venue_site', group: 'hospitality', title: 'Wedding or event venue', blurb: 'Spaces, capacity, packages, a photo tour and a tour or date request.', project: 'Venue site',
    pages: [
      { title: 'Home and spaces', body: 'A home page with the best photo, and a page per space with capacity, layout options and photos.' },
      { title: 'Packages and vendors', body: 'Packages as the client prices them, what is included, and preferred vendors.' },
      { title: 'Tour and date request', body: `A request form (event type, date, guest count) ${FORM}.` },
    ], launch: 'Check capacity numbers match what the client sent.', notes: 'Venue. Photos and capacity first.' },
  { id: 'church_site', group: 'community', title: 'Church or faith community', blurb: 'Service times, what to expect, events, ministries and online giving.', project: 'Church site',
    pages: [
      { title: 'Home and plan a visit', body: 'Service times and address at the top, and a plan-a-visit page: parking, kids, what to expect.' },
      { title: 'Events, ministries and messages', body: 'Events from one data file, a page per ministry, and links to recorded messages on the client\'s own video channel.' },
      { title: 'Giving and contact', body: `A give button that opens the client's own giving tool. A contact and prayer request form ${FORM}.` },
    ], launch: 'Check service times are right on every page.', notes: 'Faith community. Welcoming. Service times on every page.' },
  { id: 'tutoring_site', group: 'community', title: 'Tutoring or small school', blurb: 'Subjects, tutors or teachers, prices, results and an enrollment inquiry.', project: 'Tutoring site',
    pages: [
      { title: 'Home and subjects', body: 'A home page that names who they help, and a page per subject or program with ages and format (online or in person).' },
      { title: 'Tutors and pricing', body: 'Tutor bios with qualifications, and prices or packages as the client sends them.' },
      { title: 'Enrollment inquiry', body: `An inquiry form (student age, subject, goals) ${FORM}. Ask for the parent's details, not the child's.` },
    ], launch: 'Check no form collects a child\'s personal details.', notes: 'Education. Encouraging and clear.' },
  { id: 'daycare_site', group: 'community', title: 'Daycare or preschool', blurb: 'Programs by age, a day in the life, staff, safety, tuition and a tour request.', project: 'Daycare site',
    pages: [
      { title: 'Home and programs', body: 'A home page with the tour button, and programs by age group with ratios and hours.' },
      { title: 'A day here, staff and safety', body: 'A sample daily schedule, staff qualifications, licensing and safety practices.' },
      { title: 'Tuition and tour request', body: `Tuition as the client shares it, and a tour request form ${FORM} with the parent's details only.` },
    ], launch: 'Check the license number and hours on every page.', notes: 'Childcare. Warm and reassuring.' },
  { id: 'hotel_site', group: 'hospitality', title: 'Hotel, B&B or vacation rental', blurb: 'Rooms, photos, amenities, the area and a book-direct button.', project: 'Hotel site',
    pages: [
      { title: 'Home and rooms', body: 'A home page with a book-direct button, and a page per room type with photos, beds and amenities.' },
      { title: 'The area and policies', body: 'Things to do nearby, getting here, and check-in, cancellation and pet policies.' },
      { title: 'Book direct and contact', body: `${EMBED('booking engine')} A contact form ${FORM}.` },
    ], launch: 'Check the book-direct button works on a phone.', notes: 'Hospitality. Photos first. Book-direct on every page.' },
  { id: 'food_truck_site', group: 'hospitality', title: 'Food truck', blurb: 'Today\'s location, the weekly schedule, the menu and catering requests.', project: 'Food truck site',
    pages: [
      { title: 'Home and where we are today', body: 'A home page with this week\'s locations from one data file the owner edits from a phone in a minute.' },
      { title: 'Menu', body: 'The menu as one simple file, with prices exactly as the client sent them.' },
      { title: 'Catering requests', body: `A catering form (date, guests, place) ${FORM}.` },
    ], launch: 'Check the owner can change today\'s location in under a minute.', notes: 'Food truck. Fun, short, location first.' },
  { id: 'brewery_site', group: 'hospitality', title: 'Bar, brewery or winery', blurb: 'What is on tap, hours, events, private bookings and an age notice.', project: 'Brewery site',
    pages: [
      { title: 'Home and on tap', body: 'A home page with hours and today\'s events, and an on-tap or wine list page from one data file.' },
      { title: 'Events and food', body: 'Events from one data file, and food trucks or a kitchen menu.' },
      { title: 'Private events and contact', body: `A private event request form ${FORM}. An age notice if the client's area needs one.` },
    ], launch: 'Check hours and the on-tap list are current.', notes: 'Bar or brewery. Friendly. Hours on every page.' },
  { id: 'coach_site', group: 'pro', title: 'Coach or consultant', blurb: 'Who they help, offers, results, a lead magnet and a discovery-call link.', project: 'Coaching site',
    pages: [
      { title: 'Home and who it is for', body: 'A home page with one clear promise and the discovery-call button, and an about page with the coach\'s story.' },
      { title: 'Offers and results', body: 'Each offer with what is included and the price if the client shares it, and real testimonials.' },
      { title: 'Lead magnet and call booking', body: `A free guide sign-up ${FORM}, and the client's own scheduling link for calls.` },
    ], launch: 'Check the call booking link opens the client\'s own calendar.', notes: 'Coach. Personal and direct.' },
  { id: 'therapist_site', group: 'health', title: 'Therapist or counselor', blurb: 'Specialties, approach, fees and insurance, and a private first contact.', project: 'Therapy practice site',
    pages: [
      { title: 'Home and specialties', body: 'A home page that speaks to the client\'s ideal client, and a page per specialty in plain, kind words.' },
      { title: 'Approach, fees and insurance', body: 'How sessions work (in person or online), fees, sliding scale and insurance taken.' },
      { title: 'Private first contact', body: `A short contact form ${FORM} that asks only for name, email and best time, and says not to share details. A crisis line on every page.` },
    ], launch: 'Check a crisis line is on every page and the form asks for nothing sensitive.', notes: 'Therapy. Gentle, private, plain.' },
  { id: 'band_site', group: 'creators', title: 'Musician or band', blurb: 'Music, upcoming shows, videos, press kit and a booking contact.', project: 'Band site',
    pages: [
      { title: 'Home and music', body: 'A home page with the newest release, and a music page with players embedded from the client\'s own streaming links.' },
      { title: 'Shows and press kit', body: 'Upcoming shows from one data file with ticket links, and a press kit page with bio, photos and contacts.' },
      { title: 'Merch and booking', body: `A link to the client's own merch store, and a booking form ${FORM}.` },
    ], launch: 'Check every ticket and streaming link opens.', notes: 'Music. Show the art.' },
  { id: 'author_site', group: 'creators', title: 'Author or book launch', blurb: 'Books with buy links, events, a newsletter sign-up and a media page.', project: 'Author site',
    pages: [
      { title: 'Home and books', body: 'A home page with the newest book, and a page per book with the cover, blurb and buy links.' },
      { title: 'Events and media', body: 'Readings and events from one data file, and a media page with bio, photos and interviews.' },
      { title: 'Newsletter and contact', body: `A newsletter sign-up into the client's own email tool, and a contact form ${FORM}.` },
    ], launch: 'Check every buy link opens the right book.', notes: 'Author. Covers lead.' },
  { id: 'podcast_site', group: 'creators', title: 'Podcast site', blurb: 'Episodes from the RSS feed, show notes, guests, and subscribe buttons.', project: 'Podcast site',
    pages: [
      { title: 'Home and episodes from RSS', body: 'Read the client\'s podcast RSS feed when the site builds and list episodes with players and show notes. A new episode appears on the next build.' },
      { title: 'About, hosts and guests', body: 'An about page, host bios, and a guest page.' },
      { title: 'Subscribe and be a guest', body: `Subscribe buttons for each app the show is on, and a be-a-guest form ${FORM}.` },
    ], launch: 'Check the newest episode shows after a rebuild.', notes: 'Podcast. Newest episode first.' },
  { id: 'multi_location_site', group: 'growth', title: 'Multi-location business', blurb: 'A page per location with its own hours, map and contact, built for local search.', project: 'Multi-location site',
    pages: [
      { title: 'Home and location finder', body: 'A home page with a list of locations by city, read from one data file the client edits.' },
      { title: 'One page per location', body: 'A page per location with its own address, phone, hours, map, team and local business details for search engines.' },
      { title: 'Shared services and contact', body: `Shared service pages, and a contact form ${FORM} that asks which location.` },
    ], launch: 'Check each location page has the right address, phone and hours.', notes: 'Multiple locations. Every page says which location.' },
  { id: 'architect_site', group: 'pro', title: 'Architect or interior designer', blurb: 'Projects, process, services and a project inquiry for a design studio.', project: 'Design studio site',
    pages: [
      { title: 'Home and projects', body: 'A home page with three standout projects, and a page per project with large photos, the brief and the result.' },
      { title: 'Process and services', body: 'How a project runs from first meeting to handover, and services offered.' },
      { title: 'Project inquiry', body: `An inquiry form (project type, location, budget range) ${FORM}.` },
    ], launch: 'Check large photos are sized for the web.', notes: 'Design studio. Quiet, image-led.' },
  { id: 'advisor_site', group: 'pro', title: 'Insurance or financial advisor', blurb: 'Services, who they help, credentials, required disclosures and a meeting request.', project: 'Advisor site',
    pages: [
      { title: 'Home and services', body: 'A home page that says who the advisor helps, and a page per service in plain words.' },
      { title: 'About and credentials', body: 'The advisor\'s story, licenses and credentials, and the disclosures their regulator requires.' },
      { title: 'Meeting request', body: `A meeting request form ${FORM} that asks for no account numbers or financial details.` },
    ], launch: 'Check the required disclosures are on every page.', notes: 'Advisor. Trustworthy, no promises of returns.' },
  { id: 'physio_site', group: 'health', title: 'Chiropractor or physical therapy', blurb: 'Conditions treated, the team, insurance, new-patient info and booking.', project: 'Clinic site',
    pages: [
      { title: 'Home and conditions treated', body: 'A home page with booking up front, and a page per condition treated in plain words.' },
      { title: 'Team, insurance and first visit', body: 'Provider bios, insurance taken, and what to expect at the first visit.' },
      { title: 'Booking and contact', body: `${EMBED('booking tool')} A contact form ${FORM} that says not to send health details.` },
    ], launch: 'Check no form asks for health information.', notes: 'Clinic. Calm and clear.' },
  { id: 'waitlist_site', group: 'growth', title: 'Coming soon and waitlist page', blurb: 'One page that announces what is coming and collects a waitlist before launch.', project: 'Waitlist page',
    pages: [
      { title: 'Coming soon page', body: 'One page: what is coming, who it is for, when, and one sign-up box. Remove every other page of the kit.' },
      { title: 'Waitlist sign-up', body: `The sign-up posts ${FORM}, or to the client's own email tool. A thank-you message with a share link.` },
      { title: 'Social preview and launch switch', body: 'A social preview image and title, and a note in the README on how to swap this page for the full site at launch.' },
    ], launch: 'Check the sign-up arrives and the social preview shows.', notes: 'Pre-launch. One message, one box.' },
  { id: 'florist_site', group: 'hospitality', title: 'Florist or gift shop', blurb: 'Bouquets and gifts with prices, same-day delivery areas, occasions and an order link.', project: 'Florist site',
    pages: [
      { title: 'Home and occasions', body: 'A home page with this season\'s bouquets, and pages for weddings, sympathy and everyday gifts.' },
      { title: 'Shop and delivery areas', body: `Products from one data file with photos and prices. ${EMBED('online shop (Shopify, Square or similar)')} Delivery areas and same-day cut-off times.` },
      { title: 'Custom orders and contact', body: `A custom order form (occasion, date, budget) ${FORM}.` },
    ], launch: 'Check the same-day cut-off time is right on every page.', notes: 'Florist. Photos first, delivery cut-off always visible.' },
]);
