import { gql } from "graphql-tag"

export default gql`
  enum Sender {
    AGENT
    CUSTOMER
  }

  type Customer {
    name: String
    email: String
  }

  type OTP {
    code: String
    expiresAt: DateTime
  }

  type Conversation {
    _id: ID!
    customer: Customer
    assignedAgent: User
    otps: [OTP]
    lastMessage: Message
  }

  type ConversationConnection {
    total: Int!
    pages: Int!
    edges: [ConversationEdge!]!
    pageInfo: PageInfo!
  }

  type ConversationNode {
    _id: ID!
    customerName: String
    customerEmail: String!
    assignedAgentName: String
    lastMessageText: String
    sentAt: DateTime
  }

  type ConversationEdge {
    node: ConversationNode!
    cursor: String!
  }

  type MessageAttachment {
    url: String
    type: String
    size: Int
  }

  type Message {
    conversation: Conversation
    text: String
    sender: Sender
    agent: User
    attachment: MessageAttachment
    sentAt: DateTime
    receivedAt: DateTime
  }

  type DetailedConversation {
    conversation: Conversation
    messages: [Message]
    totalMessages: Int
  }

  type MessageResponse {
    ok: Boolean
    message: String
    sender: Sender
  }

  input MessageAttachmentInput {
    url: String
    type: String
    size: Int
  }

  input MessageInput {
    conversation: ID
    text: String
    sender: Sender
    attachment: MessageAttachmentInput
  }

  input CustomerInput {
    name: String
    email: String
  }

  input ConversationInput {
    customer: CustomerInput
    assignedAgent: ID
  }

  type VerifiedOTPResponse {
    ok: Boolean
    message: String
    conversation: Conversation
  }

  type Query {
    fetchDetailedConversation(_id: ID!, first: Int!): DetailedConversation
    conversations(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): ConversationConnection!
  }

  type Mutation {
    # for logged in users
    createConversation(input: ConversationInput): Response!
    sendOTP(email: String!): Response
    verifyOTP(code: String!, email: String!): VerifiedOTPResponse!
    assignConversationAgent(_id: ID!, agent: ID): Response
    addCustomerName(email: String, name: String!): Response
    # for messaging
    sendMessage(input: MessageInput): MessageResponse!
  }

  type NewMessagePayload {
    convoId: ID!
    latestMessage: Message!
  }

  type Subscription {
    newMessage(_id: ID!): NewMessagePayload!
  }
`
