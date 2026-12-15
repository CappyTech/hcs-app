import mongoose from 'mongoose';
import schemas from '@cappytech/hcs-schemas';
const { paymentMethod, uuidField } = schemas;

// strict: false — KashFlow's documented shape for this entity is undocumented;
// undeclared fields written by hcs-sync must survive round-trips.
const paymentMethodSchema = new mongoose.Schema({
  uuid: uuidField,
  ...paymentMethod.fields,
}, { timestamps: true, strict: false });

paymentMethod.indexes.forEach(idx => paymentMethodSchema.index(idx.fields, idx.options));

export default {
  modelName: 'paymentMethod',
  schema: paymentMethodSchema
};
