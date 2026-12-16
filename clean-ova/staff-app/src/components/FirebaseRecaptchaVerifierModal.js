import React from 'react';
import { ActivityIndicator, Button, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';

const FIREBASE_WEB_SDK_VERSION = '8.0.0';

const safeJson = value => JSON.stringify(value || {}).replace(/</g, '\\u003c');

function recaptchaHtml(firebaseConfig) {
  const authDomain = String(firebaseConfig.authDomain || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><script src="https://www.gstatic.com/firebasejs/${FIREBASE_WEB_SDK_VERSION}/firebase-app.js"></script><script src="https://www.gstatic.com/firebasejs/${FIREBASE_WEB_SDK_VERSION}/firebase-auth.js"></script><script>firebase.initializeApp(${safeJson(firebaseConfig)});</script><style>html,body{height:100%;margin:0;padding:0}#recaptcha-cont{width:100%;min-height:420px}</style></head><body><div id="recaptcha-cont" class="g-recaptcha"></div><script>function post(type,token){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:type,token:token}));}function onLoad(){post('load');firebase.auth().languageCode='en';window.recaptchaVerifier=new firebase.auth.RecaptchaVerifier('recaptcha-cont',{size:'normal',callback:function(token){post('verify',token);},'expired-callback':function(){post('expired');}});window.recaptchaVerifier.render();}function onError(){post('error');}</script><script src="https://www.google.com/recaptcha/api.js?onload=onLoad&render=explicit" onerror="onError()"></script></body></html>`;
}

export default class FirebaseRecaptchaVerifierModal extends React.Component {
  constructor(props) {
    super(props);
    this.state = { visible: false, loaded: false, resolve: null, reject: null };
    this.onMessage = this.onMessage.bind(this);
    this.cancel = this.cancel.bind(this);
  }

  get type() {
    return 'recaptcha';
  }

  // Firebase calls verifier._reset() after every phone verification (success or failure).
  // Without it, sign-in throws "... is not a function" even when the SMS was sent.
  _reset() {
    this.setState({ visible: false, loaded: false, resolve: null, reject: null });
  }

  verify() {
    return new Promise((resolve, reject) => {
      this.setState({ visible: true, loaded: false, resolve, reject });
    });
  }

  onMessage(event) {
    let data;
    try {
      data = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (data.type === 'load') {
      this.setState({ loaded: true });
    } else if (data.type === 'verify') {
      const { resolve } = this.state;
      this.setState({ visible: false, loaded: false, resolve: null, reject: null }, () => resolve && resolve(data.token));
    } else if (data.type === 'error') {
      const { reject } = this.state;
      this.setState({ visible: false, loaded: false, resolve: null, reject: null }, () => reject && reject(new Error('Could not load reCAPTCHA. Check your internet connection.')));
    } else if (data.type === 'expired') {
      this.setState({ loaded: false });
    }
  }

  cancel() {
    const { reject } = this.state;
    this.setState({ visible: false, loaded: false, resolve: null, reject: null }, () => reject && reject(new Error('reCAPTCHA was cancelled')));
  }

  render() {
    const { firebaseConfig } = this.props;
    const { visible, loaded } = this.state;
    if (!firebaseConfig || !firebaseConfig.authDomain) return null;
    return (
      <Modal visible={visible} animationType="slide" onRequestClose={this.cancel}>
        <SafeAreaView style={styles.container}>
          <View style={styles.header}>
            <Text style={styles.title}>Verify you are human</Text>
            <Button title="Cancel" onPress={this.cancel} />
          </View>
          <View style={styles.content}>
            <WebView
              source={{ baseUrl: `https://${String(firebaseConfig.authDomain).replace(/^https?:\/\//, '').replace(/\/+$/, '')}`, html: recaptchaHtml(firebaseConfig) }}
              originWhitelist={['*']}
              javaScriptEnabled
              mixedContentMode="never"
              onShouldStartLoadWithRequest={request => /^(https:|about:)/i.test(String(request.url || ''))}
              scalesPageToFit
              automaticallyAdjustContentInsets
              onMessage={this.onMessage}
            />
            {!loaded ? <ActivityIndicator style={styles.loader} size="large" /> : null}
          </View>
        </SafeAreaView>
      </Modal>
    );
  }
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  header: { height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#dbe4f0' },
  title: { fontSize: 16, fontWeight: '700', color: '#17223b' },
  content: { flex: 1 },
  loader: { position: 'absolute', top: 20, alignSelf: 'center' }
});
