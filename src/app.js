require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const usersRoutes = require('./routes/users.routes');
const servicesRoutes = require('./routes/services.routes');
const reviewsRoutes = require('./routes/reviews.routes');
const visitsRoutes = require('./routes/visits.routes');
const adminMessagesRoutes = require('./routes/admin-messages.routes');
const summaryRoutes = require('./routes/summary.routes');
const jobsRoutes = require('./routes/jobs.routes');
const whatsappRoutes = require('./routes/whatsapp.routes');
const templatesRoutes = require('./routes/templates.routes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();

const allowedOrigin = process.env.FRONTEND_ORIGIN;
const corsOptions = allowedOrigin
  ? { origin: allowedOrigin.split(',').map((o) => o.trim()) }
  : process.env.NODE_ENV === 'production'
    ? { origin: false }
    : {};

app.use(cors(corsOptions));
app.use(express.json({ limit: '2mb' })); // banner upload (base64 image) rides on JSON

app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

app.use('/api/summary', summaryRoutes);

app.use('/api/admin', authRoutes);
app.use('/api/admin', adminMessagesRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/services', servicesRoutes);
app.use('/api/reviews', reviewsRoutes);
app.use('/api/visits', visitsRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/templates', templatesRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
