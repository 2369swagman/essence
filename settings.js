// The knobs. Everything here is safe to change; restart the app afterwards.
export default {
  siteName: 'AlxxPham Pen Pals',
  hostName: 'Alxx',              // how the app refers to you

  maxWords: 250,
  lettersPerWeek: 4,             // Sunday, by Tuesday, by Thursday, by Saturday
  lettersBeforeReveal: 3,        // letters each before names or socials can be shared
  giveUpAfterDays: 14,           // an unfinished exchange quietly ends after this long

  timeZone: 'America/New_York',  // decides when a new day starts
  mailHour: 7,                   // the mail goes out at this hour (0-23), once a day

  // Practice mode adds pretend people, one-click sign-in and a "jump to tomorrow" button.
  // It must be false before real people use the app.
  practiceMode: true,
  port: 3000,
};
