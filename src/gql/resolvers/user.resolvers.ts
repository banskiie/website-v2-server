export default {
  Query: {
    user: async (_: any, { _id }: { _id: string }, { models }: any) => {
      return await models.User.findById(_id)
    },
    users: async (_: any, __: any, { models }: any) => {
      return await models.User.find()
    },
  },
  Mutation: {
    createUser: async (_: any, { input }: { input: any }, { models }: any) => {
      const newUser = new models.User(input)
      await newUser.save()
      return newUser
    },
    updateUser: async (_: any, { input }: { input: any }, { models }: any) => {
      const updatedUser = await models.User.findByIdAndUpdate(
        input._id,
        input,
        { new: true }
      )
      return updatedUser
    },
    deleteUser: async (_: any, { _id }: { _id: string }, { models }: any) => {
      await models.User.findByIdAndDelete(_id)
      return true
    },
  },
}
