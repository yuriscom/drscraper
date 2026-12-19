const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const passport = require('passport');
const Auth0Strategy = require('passport-auth0');

require('dotenv').config({path: path.join(__dirname, '..', '.env')});

const scraper = require('./scraper');

const port = process.env.SIMPLE_PORT || 3001;

passport.use(new Auth0Strategy(
  {
    domain: process.env.AUTH0_DOMAIN,
    clientID: process.env.AUTH0_CLIENT_ID,
    clientSecret: process.env.AUTH0_CLIENT_SECRET,
    callbackURL: process.env.SIMPLE_AUTH0_CALLBACK_URL || `http://localhost:${port}/callback`
  },
  (accessToken, refreshToken, extraParams, profile, done) => done(null, profile)
));
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

const app = express();
app.set('views', __dirname);
app.set('view engine', 'ejs');

app.use(session({
  name: 'simple.sid',
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false
}));
app.use(passport.initialize());
app.use(passport.session());
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(require('../routes/auth'));

function renderForm(req, res, error) {
  res.status(error ? 400 : 200).render('form', {user: req.user, query: req.query, error: error || null});
}

app.get('/', (req, res) => renderForm(req, res));

app.get('/download', async (req, res) => {
  if (!req.user) {
    return res.redirect('/login');
  }
  const params = {
    doctorType: req.query.doctorType,
    spec: req.query.spec,
    city: req.query.city,
    postal: req.query.postal
  };
  try {
    const {doctors, split} = await scraper.scrape(params);
    res.attachment(scraper.filename(params, split));
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(scraper.toXlsx(doctors));
  } catch (err) {
    console.error(`Scrape failed: ${err.message}`);
    renderForm(req, res, err.message);
  }
});

app.listen(port, () => console.log(`Simple scraper listening on port ${port}`));
