const { MongoMemoryServer } = require('mongodb-memory-server');

// Una sola base en memoria para todas las pruebas: con una por fichero, a veces chocaban al arrancar.
module.exports = async () => {
  globalThis.mongodPruebas = await MongoMemoryServer.create();
  process.env.MONGO_URL_PRUEBAS = globalThis.mongodPruebas.getUri();
};
