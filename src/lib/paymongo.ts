import axios from "axios"

const options = {
  method: "POST",
  url: "https://api.paymongo.com/v1/payment_intents",
  headers: {
    accept: "application/json",
    "content-type": "application/json",
    authorization: "Basic c2tfdGVzdF9wTGV3c3JpWFR5M3VUMk5zMmMxbXdLdmI6",
  },
  data: {
    data: {
      attributes: {
        amount: 2000,
        payment_method_allowed: ["qrph", "card", "gcash"],
        payment_method_options: { card: { request_three_d_secure: "any" } },
        currency: "PHP",
        capture_type: "automatic",
      },
    },
  },
}

axios
  .request(options)
  .then((res) => console.log(res.data))
  .catch((err) => console.error(err))
