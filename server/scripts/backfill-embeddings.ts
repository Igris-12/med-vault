import dotenv from 'dotenv';
dotenv.config();

import { connectDB } from '../src/config/db.js';
import DocumentModel from '../src/models/Document.js';
import { generateEmbedding } from '../src/services/geminiService.js';
import mongoose from 'mongoose';

async function run() {
  await connectDB();
  console.log('Connected to MongoDB.');

  const docs = await DocumentModel.find({});
  let count = 0;

  for (const doc of docs) {
    if (!doc.embedding || doc.embedding.length === 0) {
      console.log(`Generating embedding for document: ${doc.filename}...`);
      
      const contentToEmbed = `
        Type: ${doc.documentType}
        Date: ${doc.documentDate}
        Hospital: ${doc.sourceHospital}
        Doctor: ${doc.doctorName}
        Conditions: ${doc.conditionsMentioned.join(', ')}
        Summary: ${doc.summaryClinical}
        Key Findings: ${doc.keyFindings.join('; ')}
        Tags: ${doc.tags.join(', ')}
      `.trim();

      try {
        const embedding = await generateEmbedding(contentToEmbed);
        doc.embedding = embedding;
        await doc.save();
        count++;
        console.log(`✅ Success: ${doc.filename}`);
      } catch (err) {
        console.error(`❌ Failed to embed ${doc.filename}:`, err);
      }
    } else {
      console.log(`⏭️ Skipped (already has embedding): ${doc.filename}`);
    }
  }

  console.log(`\n🎉 Finished! Generated ${count} embeddings.`);
  await mongoose.disconnect();
  process.exit(0);
}

run();
