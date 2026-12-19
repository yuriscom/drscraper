const axios = require('axios');
const json2xls = require('json2xls');
const doctorParser = require('../tasks/generators/ds/doctor-parser');

const BASE_URL = 'https://register.cpso.on.ca';
const DETAIL_CONCURRENCY = 5;
const SPLIT_CONCURRENCY = 3;

const http = axios.create({
  baseURL: BASE_URL,
  timeout: 30000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    'X-Requested-With': 'XMLHttpRequest'
  }
});

function buildSearchForm({doctorType, spec, city, postal}) {
  const form = new URLSearchParams({'cbx-includeinactive': 'on'});
  if (doctorType === 'family') {
    form.set('doctorType', 'Family Doctor');
  } else if (spec) {
    form.set('doctorType', 'Specialist');
    form.set('SpecialistType', spec);
  }
  if (city) {
    form.set('HospitalLocation', city);
  } else if (postal) {
    form.set('postalCode', postal.trim().toUpperCase());
  }
  return form;
}

// totalcount is -1 when the registry refuses a search with more than 100 matches.
async function runSearch(form) {
  const {data} = await http.post('/Get-Search-Results/', form);
  const body = typeof data === 'string' ? JSON.parse(data) : data;
  return {overCap: body.totalcount === -1, results: body.results || []};
}

// lastName matches anywhere in the name, so the 26 single-letter searches together cover every doctor
// unless one of them is itself over the cap.
async function searchByLetter(params) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const parts = await mapWithConcurrency(letters, SPLIT_CONCURRENCY, (letter) => {
    const form = buildSearchForm(params);
    form.set('lastName', letter);
    return runSearch(form);
  });
  const byNumber = new Map();
  parts.forEach((part) => part.results.forEach((result) => byNumber.set(result.cpsonumber, result)));
  const overCapLetters = letters.filter((letter, i) => parts[i].overCap);
  if (overCapLetters.length) {
    console.warn(`Split search still over the cap for letters: ${overCapLetters.join(', ')}`);
  }
  return [...byNumber.values()];
}

async function search(params) {
  const first = await runSearch(buildSearchForm(params));
  let results = first.results;
  const split = first.overCap && !params.city && Boolean(params.postal);
  if (split) {
    results = await searchByLetter(params);
  } else if (first.overCap) {
    throw new Error('More than 100 results. Narrow the search (the registry does not return larger result sets).');
  }
  if (results.length === 0) {
    throw new Error('No results found.');
  }
  return {results, split};
}

function detailUrl(cpsoNumber) {
  return `${BASE_URL}/physician-info/?cpsonum=${cpsoNumber}`;
}

function fromSearchResult(result) {
  const [lastname, ...rest] = result.name.split(',');
  const clean = (value) => (value || '').trim().replace(/\s+/g, ' ');
  return {
    id: result.cpsonumber,
    url: detailUrl(result.cpsonumber),
    firstname: clean(rest.join(',')),
    lastname: clean(lastname),
    language: '',
    gender: '',
    phone: result.phonenumber || '',
    fax: result.fax || '',
    address: result.street1 || '',
    address2: [result.street2, result.street3, result.street4].filter(Boolean).join(', '),
    city: result.city || '',
    province: result.province || '',
    postal: result.postalcode || '',
    'Registration Class': '',
    specialties: result.specialties || '',
    'Secondary Phone': '',
    'Secondary Fax': '',
    'Secondary Address': '',
    'Secondary Address2': '',
    'Secondary City': '',
    'Secondary Province': '',
    'Secondary Postal': ''
  };
}

async function fetchDoctor(result) {
  const url = detailUrl(result.cpsonumber);
  try {
    const {data} = await http.get(url);
    return doctorParser.parseDoctorDetails(data, url);
  } catch (err) {
    console.error(`Detail page failed for ${result.cpsonumber}: ${err.message}`);
    return fromSearchResult(result);
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return out;
}

async function scrape(params) {
  const {results, split} = await search(params);
  const doctors = await mapWithConcurrency(results, DETAIL_CONCURRENCY, fetchDoctor);
  return {doctors, split};
}

function toXlsx(doctors) {
  return Buffer.from(json2xls(doctors), 'binary');
}

function filename({doctorType, spec, city, postal}, split) {
  const kind = doctorType === 'family' ? 'family' : (spec || 'any');
  const safe = (value) => String(value || '0').replace(/[^\w-]+/g, '_');
  return `data_spec${safe(kind)}_city${safe(city)}_postal${safe(postal)}${split ? '_split_may_be_incomplete' : ''}.xlsx`;
}

module.exports = {scrape, toXlsx, filename};

if (require.main === module) {
  const args = require('yargs-parser')(process.argv.slice(2), {string: ['postal', 'city', 'spec', 'doctorType', 'out']});
  scrape(args).then(({doctors, split}) => {
    console.log(`${doctors.length} doctors${split ? ' (split search, may be incomplete)' : ''}`);
    if (args.out) {
      require('fs').writeFileSync(args.out, toXlsx(doctors));
      console.log(`Wrote ${args.out}`);
    } else {
      console.log(JSON.stringify(doctors[0], null, 2));
    }
  }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
