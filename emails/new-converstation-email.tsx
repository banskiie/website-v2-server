import {
  Body,
  pixelBasedPreset,
  Tailwind,
  Img,
  Html,
  Head,
  Heading,
  Container,
  Font,
  Section,
  Text,
  Hr,
  Row,
  Column,
  Link,
} from "@react-email/components"
import type { IConversation } from "../src/types/conversation.interface.js"

const NewConversationEmail = ({
  conversation,
}: {
  conversation: IConversation
}) => {
  return (
    <Tailwind
      config={{
        presets: [pixelBasedPreset],
        theme: {
          extend: {
            colors: {
              brand: "black",
              primary: "#facc16",
              link: "#3b82f6",
            },
          },
        },
      }}
    >
      <Html lang="en" className="bg-white">
        <Head>
          <Font
            fontFamily="Roboto"
            fallbackFontFamily="Verdana"
            webFont={{
              url: "https://fonts.gstatic.com/s/roboto/v27/KFOmCnqEu92Fr1Mu4mxKKTU1Kg.woff2",
              format: "woff2",
            }}
            fontWeight={400}
            fontStyle="normal"
          />
        </Head>
        <Body className="bg-gray-200 p-1">
          <Container className="bg-slate-50 max-w-[640px]">
            <Section className="text-center bg-primary/20 p-4 w-[640px]">
              <Img
                src="https://laundry-job-order.vercel.app/images/sportscenterlogo_emailsignature_black.png"
                alt="C-ONE Badminton Challenge"
                className="block w-full max-w-[280px] mx-auto object-contain"
              />
            </Section>
            <Section className="p-5 gap-4 flex flex-col">
              <Section className="text-center mb-4">
                <Heading className="text-2xl font-bold m-0 mb-2">
                  Support Ticket Created
                </Heading>
                <Text className="text-sm text-gray-600 m-0">
                  Your new conversation has been opened and assigned a support
                  ticket. Our team will respond shortly.
                </Text>
              </Section>
              <Text>Hello, {conversation?.customer?.name || "Customer"}!</Text>
              <Text className="mb-3">
                We've successfully created a support ticket for you. A
                designated agent will be assigned to assist you shortly. This
                ticket serves as your direct communication channel where all
                your concerns, questions, and important information will be
                documented and addressed.
              </Text>
              <Section className="bg-white p-3 border border-dashed bg-white border-gray-500 rounded text-sm">
                <span>To check your registration status:</span>
                <ul className="list-disc text-sm pl-5 m-0 mt-1">
                  <li>
                    Visit our official page:{" "}
                    <Link
                      href="https://c-one.ph/sports-center/courts"
                      className="text-link hover:underline"
                    >
                      C-ONE Sports Center
                    </Link>
                  </li>
                  <li>
                    Click on <strong>Check My Registration Status</strong>.
                  </li>
                  <li>
                    Enter your <strong>Reference Number</strong>, as shown
                    above.
                  </li>
                  <li>
                    Click <strong>Submit</strong> to view your status.
                  </li>
                </ul>
              </Section>
              <Section>
                <Row>
                  <span className="text-sm font-medium">Best regards,</span>
                </Row>
                <Row>
                  <span className="text-sm font-bold">Support Team</span> 🏸
                </Row>
              </Section>
              <Hr />
              <Section className="text-center">
                <Img
                  src="https://laundry-job-order.vercel.app/images/c_one_signature.png"
                  alt="C-ONE Badminton Challenge"
                  width="100"
                  className="block mx-auto object-contain drop-shadow-lg my-1.5"
                />
                <Section className="mt-2">
                  <span className="text-[0.65rem] text-slate-500 text-center block">
                    © C-ONE 2026 | C-ONE Sports Center | Zone 1, Kauswagan,
                    Cagayan de Oro City, Misamis Oriental
                  </span>
                  <span className="text-[0.65rem] text-slate-500 text-center block">
                    Confidential: This email may contain privileged information.
                    If you are not the intended recipient, delete it and notify
                    us. Do not copy, share, or use its contents.
                  </span>
                </Section>
              </Section>
            </Section>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  )
}

export default NewConversationEmail
