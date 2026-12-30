db.getSiblingDB('bugnary').createUser({
  user: 'bugnary',
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: 'bugnary' }],
});
