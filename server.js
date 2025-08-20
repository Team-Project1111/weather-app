// Quick Fix Script - Run this with: node fix-app.js
// This creates a working version of the server with the path issue resolved

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// MongoDB Connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/weatherapp', {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});

mongoose.connection.on('connected', () => {
  console.log('✅ Connected to MongoDB');
});

mongoose.connection.on('error', (err) => {
  console.error('❌ MongoDB connection error:', err);
});

// Weather Schema
const weatherSchema = new mongoose.Schema({
  city: { type: String, required: true },
  country: { type: String, required: true },
  temperature: { type: Number, required: true },
  feels_like: { type: Number, required: true },
  humidity: { type: Number, required: true },
  pressure: { type: Number, required: true },
  wind_speed: { type: Number, required: true },
  visibility: { type: Number, required: true },
  description: { type: String, required: true },
  icon: { type: String, required: true },
  coordinates: {
    lat: { type: Number, required: true },
    lon: { type: Number, required: true }
  },
  timestamp: { type: Date, default: Date.now },
  expiresAt: {
    type: Date,
    default: Date.now,
    expires: 600
  }
});

weatherSchema.index({ city: 1, country: 1 });
weatherSchema.index({ coordinates: 1 });

const Weather = mongoose.model('Weather', weatherSchema);

// Search History Schema
const searchHistorySchema = new mongoose.Schema({
  city: { type: String, required: true },
  country: { type: String, required: true },
  searchCount: { type: Number, default: 1 },
  lastSearched: { type: Date, default: Date.now }
});

searchHistorySchema.index({ city: 1, country: 1 }, { unique: true });
const SearchHistory = mongoose.model('SearchHistory', searchHistorySchema);

// Helper function to fetch weather from API
async function fetchWeatherFromAPI(city = null, lat = null, lon = null) {
  const API_KEY = process.env.OPENWEATHER_API_KEY;

  if (!API_KEY) {
    throw new Error('OpenWeatherMap API key is not configured');
  }

  let url;
  if (city) {
    url = `http://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(city)}&appid=${API_KEY}&units=metric`;
  } else if (lat && lon) {
    url = `http://api.openweathermap.org/data/2.5/weather?lat=${lat}&lon=${lon}&appid=${API_KEY}&units=metric`;
  } else {
    throw new Error('Either city name or coordinates are required');
  }

  try {
    const response = await axios.get(url);
    const data = response.data;

    return {
      city: data.name,
      country: data.sys.country,
      temperature: data.main.temp,
      feels_like: data.main.feels_like,
      humidity: data.main.humidity,
      pressure: data.main.pressure,
      wind_speed: Math.round(data.wind?.speed * 3.6) || 0,
      visibility: Math.round((data.visibility || 10000) / 1000),
      description: data.weather[0].description,
      icon: data.weather[0].icon,
      coordinates: {
        lat: data.coord.lat,
        lon: data.coord.lon
      }
    };
  } catch (error) {
    if (error.response) {
      const status = error.response.status;
      const message = error.response.data?.message || 'Unknown error';

      if (status === 404) {
        throw new Error('City not found. Please check the spelling and try again.');
      } else if (status === 401) {
        throw new Error('API authentication failed');
      } else if (status === 429) {
        throw new Error('Too many requests. Please try again later.');
      } else {
        throw new Error(`Weather service error: ${message}`);
      }
    } else if (error.request) {
      throw new Error('Unable to connect to weather service. Please check your internet connection.');
    } else {
      throw new Error('An unexpected error occurred while fetching weather data');
    }
  }
}

// Helper functions
async function saveWeatherData(weatherData) {
  try {
    const weather = new Weather(weatherData);
    await weather.save();
    return weather;
  } catch (error) {
    console.error('Error saving weather data:', error);
    return weatherData;
  }
}

async function updateSearchHistory(city, country) {
  try {
    await SearchHistory.findOneAndUpdate(
      { city: city.toLowerCase(), country: country },
      {
        $inc: { searchCount: 1 },
        $set: { lastSearched: new Date() }
      },
      { upsert: true, new: true }
    );
  } catch (error) {
    console.error('Error updating search history:', error);
  }
}

// FIXED ROUTES - Using different approach to avoid path-to-regexp issues

// Get weather by city name - FIXED VERSION
app.get('/api/weather/city/*', async (req, res) => {
  try {
    // Extract city name from the path manually
    const fullPath = req.path;
    const cityName = fullPath.replace('/api/weather/city/', '').trim();

    if (!cityName) {
      return res.status(400).json({ error: 'City name is required' });
    }

    console.log(`🔍 Searching weather for: ${cityName}`);

    // Check cached data first
    const cachedWeather = await Weather.findOne({
      city: { $regex: new RegExp(`^${cityName}$`, 'i') }
    }).sort({ timestamp: -1 });

    if (cachedWeather && cachedWeather.timestamp > new Date(Date.now() - 10 * 60 * 1000)) {
      console.log(`📋 Returning cached data for ${cityName}`);
      await updateSearchHistory(cachedWeather.city, cachedWeather.country);
      return res.json({
        weather: cachedWeather,
        source: 'cache'
      });
    }

    // Fetch fresh data
    console.log(`🌐 Fetching fresh data for ${cityName}`);
    const weatherData = await fetchWeatherFromAPI(cityName);

    const savedWeather = await saveWeatherData(weatherData);
    await updateSearchHistory(weatherData.city, weatherData.country);

    res.json({
      weather: savedWeather,
      source: 'api'
    });

  } catch (error) {
    console.error('Error in weather city route:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Get weather by coordinates
app.get('/api/weather/coordinates', async (req, res) => {
  try {
    const { lat, lon } = req.query;

    if (!lat || !lon) {
      return res.status(400).json({ error: 'Latitude and longitude are required' });
    }

    const latitude = parseFloat(lat);
    const longitude = parseFloat(lon);

    if (isNaN(latitude) || isNaN(longitude)) {
      return res.status(400).json({ error: 'Invalid coordinates' });
    }

    console.log(`🌍 Searching weather for coordinates: ${lat}, ${lon}`);

    // Check for cached data
    const cachedWeather = await Weather.findOne({
      'coordinates.lat': { $gte: latitude - 0.05, $lte: latitude + 0.05 },
      'coordinates.lon': { $gte: longitude - 0.05, $lte: longitude + 0.05 },
      timestamp: { $gt: new Date(Date.now() - 10 * 60 * 1000) }
    }).sort({ timestamp: -1 });

    if (cachedWeather) {
      console.log(`📋 Returning cached data for coordinates`);
      await updateSearchHistory(cachedWeather.city, cachedWeather.country);
      return res.json({
        weather: cachedWeather,
        source: 'cache'
      });
    }

    // Fetch fresh data
    console.log(`🌐 Fetching fresh data for coordinates`);
    const weatherData = await fetchWeatherFromAPI(null, latitude, longitude);

    const savedWeather = await saveWeatherData(weatherData);
    await updateSearchHistory(weatherData.city, weatherData.country);

    res.json({
      weather: savedWeather,
      source: 'api'
    });

  } catch (error) {
    console.error('Error in coordinates route:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// Get search history
app.get('/api/weather/history', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;

    const searchHistory = await SearchHistory.find()
      .sort({ lastSearched: -1 })
      .limit(limit);

    const totalSearches = await SearchHistory.aggregate([
      { $group: { _id: null, total: { $sum: '$searchCount' } } }
    ]);

    const topCities = await SearchHistory.find()
      .sort({ searchCount: -1 })
      .limit(5);

    res.json({
      recentSearches: searchHistory,
      totalSearches: totalSearches[0]?.total || 0,
      topCities: topCities
    });

  } catch (error) {
    console.error('Error in history route:', error.message);
    res.status(500).json({ error: 'Failed to fetch search history' });
  }
});

// Get statistics
app.get('/api/weather/stats', async (req, res) => {
  try {
    const totalRecords = await Weather.countDocuments();
    const uniqueCities = await Weather.distinct('city').then(cities => cities.length);

    const avgTemperature = await Weather.aggregate([
      {
        $group: {
          _id: null,
          avgTemp: { $avg: '$temperature' },
          maxTemp: { $max: '$temperature' },
          minTemp: { $min: '$temperature' }
        }
      }
    ]);

    const weatherByDescription = await Weather.aggregate([
      { $group: { _id: '$description', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 5 }
    ]);

    res.json({
      totalRecords,
      uniqueCities,
      temperatureStats: avgTemperature[0] || {},
      popularWeatherTypes: weatherByDescription
    });

  } catch (error) {
    console.error('Error in stats route:', error.message);
    res.status(500).json({ error: 'Failed to fetch weather statistics' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    timestamp: new Date().toISOString(),
    database: mongoose.connection.readyState === 1 ? 'Connected' : 'Disconnected',
    nodeVersion: process.version
  });
});

// Serve frontend
app.get('/', (req, res) => {
  res.send(`
        <!DOCTYPE html>
        <html>
        <head><title>Weather App</title></head>
        <body style="font-family: Arial; text-align: center; padding: 50px;">
            <h1>🌤️ Weather App API Server</h1>
            <p>Server is running successfully!</p>
            <div style="margin: 20px;">
                <a href="/api/health" style="margin: 10px; padding: 10px; background: #007bff; color: white; text-decoration: none; border-radius: 5px;">Health Check</a>
                <a href="/api/weather/city/London" style="margin: 10px; padding: 10px; background: #28a745; color: white; text-decoration: none; border-radius: 5px;">Test API (London)</a>
                <a href="/api/weather/history" style="margin: 10px; padding: 10px; background: #ffc107; color: black; text-decoration: none; border-radius: 5px;">Search History</a>
            </div>
            <p><strong>Available Endpoints:</strong></p>
            <ul style="text-align: left; max-width: 500px; margin: 0 auto;">
                <li>GET /api/weather/city/{cityName}</li>
                <li>GET /api/weather/coordinates?lat=...&lon=...</li>
                <li>GET /api/weather/history</li>
                <li>GET /api/weather/stats</li>
                <li>GET /api/health</li>
            </ul>
        </body>
        </html>
    `);
});

// Error handling
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Weather App Server running on port ${PORT}`);
  console.log(`📊 Health Check: http://localhost:${PORT}/api/health`);
  console.log(`🌐 Frontend: http://localhost:${PORT}`);
  console.log(`🔍 Test API: http://localhost:${PORT}/api/weather/city/London`);
  console.log(`📱 Node version: ${process.version}`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received: closing server');
  mongoose.connection.close(() => {
    console.log('MongoDB connection closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('SIGINT received: closing server');
  mongoose.connection.close(() => {
    console.log('MongoDB connection closed');
    process.exit(0);
  });
});