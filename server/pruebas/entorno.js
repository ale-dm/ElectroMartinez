// Valores inventados para las pruebas. Van fijados aquí, y no leídos del entorno, para que nunca
// usen la base de datos, los pagos ni el correo de verdad, aunque exista `config/index.env`.
Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGO_URL: process.env.MONGO_URL_PRUEBAS,
  STRIPE_SECRET_KEY: 'sk_test_inventada',
  JWT_SECRET: 'solo-para-pruebas',
  RESEND_API_KEY: '', // vacío: no se envían correos
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: ''
});
