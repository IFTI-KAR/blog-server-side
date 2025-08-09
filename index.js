require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');

const app = express();
const port = process.env.PORT || 3000;

// --- CORS ---

app.use(cors({
  origin: ['http://localhost:5173', 'https://log-web-34782.web.app'],
  credentials: true
}));




app.use(express.json());
app.use(cookieParser());

// --- Middleware for Logging ---
const logger = (req, res, next) => {
  console.log('inside the logger middleware');
  next();
};

// --- JWT Verification Middleware ---
const verifyToken = (req, res, next) => {
  const token = req.cookies?.token;
  console.log('cookie token:', token);

  if (!token) {
    return res.status(401).send({ message: 'unauthorized access' });
  }

  jwt.verify(token, process.env.JWT_ACCESS_SECRET, (err, decoded) => {
    if (err) {
      return res.status(401).send({ message: 'unauthorized access' });
    }
    req.decoded = decoded;
    next();
  });
};

const uri = `mongodb+srv://${process.env.DB_USER}:${process.env.DB_PASS}@cluster0.nrfuo.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: false,
    deprecationErrors: true,
  }
});

async function run() {
  try {
    const blogCollection = client.db('Blog_web').collection('blogs');
    const wishlistCollection = client.db('Blog_web').collection('wishlists');
    const commentsCollection = client.db('Blog_web').collection('comments');

    // --- JWT Route ---
    app.post('/jwt', async (req, res) => {
      const { email } = req.body;
      const user = { email };

      const token = jwt.sign(user, process.env.JWT_ACCESS_SECRET, { expiresIn: '1d' });

      res.cookie('token', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production', // ✅ secure cookie in production
        sameSite: 'None' // ✅ required for cross-site cookies (vercel frontend/backend)
      });

      res.send({ success: true });
    });

    // --- Blog Routes ---
    app.post('/blogs', async (req, res) => {
      const blog = req.body;
      if (!blog.title || !blog.image || !blog.category || !blog.shortDesc || !blog.longDesc) {
        return res.status(400).send({ message: "All fields are required." });
      }
      const result = await blogCollection.insertOne(blog);
      res.status(201).send(result);
    });

    app.get('/blogs', async (req, res) => {
      const { search, category } = req.query;
      const filter = {};
      if (search) filter.$text = { $search: search };
      if (category && category !== 'All') filter.category = category;

      const result = await blogCollection.find(filter).sort({ _id: -1 }).toArray();
      res.send(result);
    });

    app.get('/blogs/featured', async (req, res) => {
      const allBlogs = await blogCollection.find().toArray();
      const sorted = allBlogs
        .map(blog => ({ ...blog, wordCount: blog.longDesc?.split(/\s+/).length || 0 }))
        .sort((a, b) => b.wordCount - a.wordCount)
        .slice(0, 10);
      res.send(sorted);
    });

    app.get('/blogs/recent', async (req, res) => {
      const recentBlogs = await blogCollection.find().sort({ _id: -1 }).limit(6).toArray();
      res.send(recentBlogs);
    });

    app.get('/blogs/:id', async (req, res) => {
      try {
        const blog = await blogCollection.findOne({ _id: new ObjectId(req.params.id) });
        if (!blog) return res.status(404).send({ message: 'Blog not found' });
        res.send(blog);
      } catch (err) {
        res.status(500).send({ message: 'Failed to fetch blog', error: err });
      }
    });

    app.put('/blogs/:id', async (req, res) => {
      const { id } = req.params;
      const updatedBlog = req.body;
      const result = await blogCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: updatedBlog }
      );
      if (result.matchedCount === 0) {
        return res.status(404).send({ message: 'Blog not found' });
      }
      res.send({ message: 'Blog updated', result });
    });

    // --- Wishlist Routes ---
    app.post('/wishlist', async (req, res) => {
      const { userEmail, blogId } = req.body;
      if (!userEmail || !blogId) {
        return res.status(400).send({ message: 'Missing userEmail or blogId' });
      }

      const existing = await wishlistCollection.findOne({ userEmail, blogId });
      if (existing) {
        return res.status(400).send({ message: 'Already in wishlist' });
      }

      const result = await wishlistCollection.insertOne({ userEmail, blogId });
      res.send(result);
    });

    app.get('/wishlist/:userEmail', logger, verifyToken, async (req, res) => {
      const { userEmail } = req.params;

      if (userEmail !== req.decoded.email) {
        return res.status(403).send({ message: 'forbidden access' });
      }

      try {
        const wishlisted = await wishlistCollection.find({ userEmail }).toArray();
        const blogIds = wishlisted.map(item => new ObjectId(item.blogId));
        const blogs = await blogCollection.find({ _id: { $in: blogIds } }).toArray();
        res.send(blogs);
      } catch (err) {
        res.status(500).send({ message: 'Failed to fetch wishlist', error: err });
      }
    });

    app.delete('/wishlist/:userEmail/:blogId', async (req, res) => {
      const { userEmail, blogId } = req.params;
      const result = await wishlistCollection.deleteOne({ userEmail, blogId });
      if (result.deletedCount === 0) {
        return res.status(404).send({ message: 'Not found in wishlist' });
      }
      res.send({ message: 'Removed from wishlist' });
    });

    // --- Comments ---
    app.get('/comments', async (req, res) => {
      const { blogId } = req.query;
      if (!blogId) return res.status(400).send({ message: 'Missing blogId' });

      try {
        const comments = await commentsCollection.find({ blogId }).sort({ createdAt: -1 }).toArray();
        res.send(comments);
      } catch (err) {
        res.status(500).send({ message: 'Failed to fetch comments', error: err });
      }
    });

    app.post('/comments', async (req, res) => {
      const { blogId, userName, userProfilePic, userEmail, comment, createdAt } = req.body;

      if (!blogId || !userName || !comment || !userEmail) {
        return res.status(400).send({ message: 'Missing required fields' });
      }

      const blog = await blogCollection.findOne({ _id: new ObjectId(blogId) });
      if (blog?.email === userEmail) {
        return res.status(403).send({ message: "Cannot comment on your own blog" });
      }

      const result = await commentsCollection.insertOne({
        blogId,
        userName,
        userProfilePic,
        userEmail,
        comment,
        createdAt,
      });
      res.status(201).send(result);
    });

    console.log("✅ Connected to MongoDB and backend is ready.");
  } catch (error) {
    console.error('❌ Backend Error:', error);
  }
}

run().catch(console.dir);

// --- Root Endpoint ---
app.get('/', (req, res) => {
  res.send('Blog website cooking...');
});

// --- Start Server ---
app.listen(port, () => {
  console.log(`🚀 Server running on port ${port}`);
});
