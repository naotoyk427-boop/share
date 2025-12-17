import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { LinearGradient } from 'expo-linear-gradient';
import * as Location from 'expo-location';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Animated, Dimensions, Easing, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MapView, { Marker, Polyline, Region } from 'react-native-maps';

// (インターフェース定義は変更なし)
interface LocationCoords {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  altitudeAccuracy: number | null;
  heading: number | null;
  speed: number | null;
}
interface RouteStep {
  distance: { text: string; value: number };
  duration: { text: string; value: number };
  end_location: { lat: number; lng: number };
  html_instructions: string;
  maneuver?: string;
  polyline: { points: string };
  start_location: { lat: number; lng: number };
  travel_mode: string;
}
interface Route {
  points: { latitude: number; longitude: number }[];
  steps: RouteStep[];
}

const GOOGLE_MAPS_API_KEY = "AIzaSyC5lwsz_esR5r2NuCEp_RvjpDUzwjWheh0"; // APIキー

// --- 色設定の変更 ---
// 左折（ひだり）＝緋色（赤）
const BASE_RED = 'red';
const DARK_RED = '#8B0000'; 

// 右折（みぎ）＝緑（濃いめ）
const BASE_GREEN = '#008000'; // 標準的な緑
const DARK_GREEN = '#004d00'; // 濃い緑

// 直進＝青
const STRAIGHT_BLUE = '#007AFF'; // 視認性の良い青

const APPROACHING_DISTANCE = 30;
const BLINKING_DISTANCE = 10;
const STEP_COMPLETION_DISTANCE = 5;

// --- ウェーブアニメーション用コンポーネント (速度可変版) ---
// duration プロパティを受け取るように変更
const WaveScreen = ({ color, direction, duration }: { color: string, direction: 'left' | 'right', duration: number }) => {
  const anim = useRef(new Animated.Value(0)).current;
  const { width } = Dimensions.get('window');

  useEffect(() => {
    // durationが変わったらアニメーションをリセットして再開
    anim.setValue(0);
    
    const animation = Animated.loop(
      Animated.timing(anim, {
        toValue: 1,
        duration: duration, // 外部から速度制御
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    animation.start();
    return () => animation.stop();
  }, [anim, duration]);

  const translateX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: direction === 'right' ? [-width, width] : [width, -width]
  });

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: 'black' }]}>
      {/* 背景: 光の移動を目立たせるため、ベースはほぼ黒にする */}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: 0.1 }]} />
      
      {/* 流れる光の帯: 芯のある鋭い光 */}
      <Animated.View style={{ 
        position: 'absolute', top: 0, bottom: 0, width: width,
        transform: [{ translateX }] 
      }}>
        <LinearGradient
          // 透明 -> 色 -> 白(芯) -> 色 -> 透明
          colors={['transparent', color, 'white', color, 'transparent']}
          locations={[0, 0.4, 0.5, 0.6, 1]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={{ flex: 1 }}
        />
      </Animated.View>
      
      {/* 補助アイコン */}
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <Ionicons name={direction === 'right' ? "arrow-forward" : "arrow-back"} size={150} color={color} style={{ opacity: 0.2 }} />
      </View>
    </View>
  );
};

const App = () => {
  const [location, setLocation] = useState<LocationCoords | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [screenColor, setScreenColor] = useState<string>('gray');
  const [isNavigating, setIsNavigating] = useState<boolean>(false);
  const [destination, setDestination] = useState<{ latitude: number, longitude: number } | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [infoText, setInfoText] = useState<string>('目的地を設定してください');
  const [navigationMode, setNavigationMode] = useState<'color' | 'map' | null>(null);
  const [colorName, setColorName] = useState<string>('');
  const [mapRegion, setMapRegion] = useState<Region>({
    latitude: 35.681236,
    longitude: 139.767125,
    latitudeDelta: 0.0922,
    longitudeDelta: 0.0421,
  });
  const mapRef = useRef<MapView>(null);
  
  const [offRouteTimestamp, setOffRouteTimestamp] = useState<number | null>(null);
  const [isRerouting, setIsRerouting] = useState<boolean>(false);
  const [isBlinking, setIsBlinking] = useState<boolean>(false);
  const blinkIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // --- ウェーブ制御用 State ---
  const [isWaving, setIsWaving] = useState<boolean>(false);
  const [waveDirection, setWaveDirection] = useState<'left' | 'right'>('left');
  const [waveColor, setWaveColor] = useState<string>('blue');
  const [waveDuration, setWaveDuration] = useState<number>(1500); // アニメーション速度 (ms)

  const navigation = useNavigation();

  useEffect(() => {
    // 点滅ロジック (ルート逸脱時などは使うかもしれないので残すが、右左折案内時はウェーブを優先)
    if (!isBlinking) {
      if (blinkIntervalRef.current) {
        clearInterval(blinkIntervalRef.current);
        blinkIntervalRef.current = null;
      }
      return;
    }

    if (isBlinking && !blinkIntervalRef.current) {
      const turnInfo = getTurnInfo(route!.steps[currentStepIndex], route!.steps[currentStepIndex + 1]);
      const maneuver = route?.steps[currentStepIndex]?.maneuver || '';
      let baseColor = 'gray';
      let darkColor = 'black';

      let turnDirection = turnInfo.direction;
      if (maneuver.includes('right')) turnDirection = 'right';
      if (maneuver.includes('left')) turnDirection = 'left';

      // 色設定の変更：右＝緑、左＝赤
      if (turnDirection === 'right') {
        baseColor = BASE_GREEN; darkColor = DARK_GREEN;
      } else if (turnDirection === 'left') {
        baseColor = BASE_RED; darkColor = DARK_RED;
      }
      
      setScreenColor(baseColor);
      setColorName(baseColor === BASE_RED ? '赤(点滅)' : '緑(点滅)');

      blinkIntervalRef.current = setInterval(() => {
        setScreenColor(prev => (prev === baseColor ? darkColor : baseColor));
      }, 500);
    }

    return () => {
      if (blinkIntervalRef.current) {
        clearInterval(blinkIntervalRef.current);
        blinkIntervalRef.current = null;
      }
    };
  }, [isBlinking, currentStepIndex, route]);

  useEffect(() => {
    // 位置情報取得 (変更なし)
    let locationSubscription: Location.LocationSubscription | null = null;
    (async () => {
      let { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') { setErrorMsg('位置情報へのアクセスが拒否されました。'); return; }
      
      const lastLocation = await Location.getLastKnownPositionAsync();
      if (lastLocation) {
        setLocation(lastLocation.coords);
        setMapRegion({ latitude: lastLocation.coords.latitude, longitude: lastLocation.coords.longitude, latitudeDelta: 0.01, longitudeDelta: 0.01 });
      }

      locationSubscription = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 3, timeInterval: 500 },
        (newLocation) => { setLocation(newLocation.coords); }
      );
    })();
    return () => { locationSubscription?.remove(); };
  }, []);

  useEffect(() => {
    // ナビゲーションメインロジック
    if (!isNavigating || !location || !route) return;

    if (navigationMode === 'map' && location.heading !== null) {
      mapRef.current?.animateCamera({ center: location, heading: location.heading, pitch: 45, zoom: 18 }, { duration: 450 });
    }

    if (currentStepIndex >= route.steps.length) {
      stopNavigation('目的地に到着しました。');
      return;
    }

    const currentStep = route.steps[currentStepIndex];
    const destinationOfCurrentStep = { latitude: currentStep.end_location.lat, longitude: currentStep.end_location.lng };
    const distanceToNextStep = haversine([location.latitude, location.longitude], [destinationOfCurrentStep.latitude, destinationOfCurrentStep.longitude]);

    if (distanceToNextStep < STEP_COMPLETION_DISTANCE) {
      setIsBlinking(false);
      setIsWaving(false); // ウェーブ停止
      setCurrentStepIndex(prevIndex => prevIndex + 1);
      return; 
    }

    updateScreenColor(location, currentStep, distanceToNextStep);

  }, [location, isNavigating, route, currentStepIndex, navigationMode]);
  
  const getTurnInfo = (currentStep?: RouteStep, nextStep?: RouteStep): { angle: number; direction: 'straight' | 'right' | 'left' } => {
    // 角度計算 (変更なし)
    if (!currentStep || !nextStep) {
      return { angle: 0, direction: 'straight' };
    }
    const bearing1 = getBearing(
        { latitude: currentStep.start_location.lat, longitude: currentStep.start_location.lng }, 
        { latitude: currentStep.end_location.lat, longitude: currentStep.end_location.lng }
    );
    const bearing2 = getBearing(
        { latitude: nextStep.start_location.lat, longitude: nextStep.start_location.lng }, 
        { latitude: nextStep.end_location.lat, longitude: nextStep.end_location.lng }
    );
    
    let angle = bearing2 - bearing1;
    if (angle > 180) angle -= 360;
    if (angle < -180) angle += 360;

    if (angle > 40) return { angle, direction: 'right' };
    if (angle < -40) return { angle, direction: 'left' };
    return { angle, direction: 'straight' };
  };
  
  const updateScreenColor = (currentLocation: LocationCoords, currentStep: RouteStep, distanceToNextStep: number) => {
    const nextStep = currentStepIndex < route!.steps.length - 1 ? route!.steps[currentStepIndex + 1] : undefined;
    const turnInfo = getTurnInfo(currentStep, nextStep);
    const maneuver = currentStep.maneuver || '';
    
    let isTurnUpcoming = turnInfo.direction !== 'straight';
    let turnDirection = turnInfo.direction;

    if (maneuver.includes('right')) { isTurnUpcoming = true; turnDirection = 'right'; } 
    else if (maneuver.includes('left')) { isTurnUpcoming = true; turnDirection = 'left'; }

    // --- 方位チェックとルート逸脱判定 ---
    if (currentLocation.heading === null) {
      setScreenColor('gray'); setColorName('グレー'); setInfoText('方位情報を取得中です'); return;
    }

    const userHeading = currentLocation.heading;
    const primaryDestinationCoords = { latitude: currentStep.end_location.lat, longitude: currentStep.end_location.lng };
    const primaryRouteHeading = getBearing(currentLocation, primaryDestinationCoords);
    let primaryHeadingDiff = Math.abs(userHeading - primaryRouteHeading);
    if (primaryHeadingDiff > 180) primaryHeadingDiff = 360 - primaryHeadingDiff;

    let isAligned = primaryHeadingDiff <= 75;

    const startOfFirstStep = route!.steps[0].start_location;
    const distanceToStart = haversine([currentLocation.latitude, currentLocation.longitude], [startOfFirstStep.lat, startOfFirstStep.lng]);
    const isGracePeriod = currentStepIndex === 0 && distanceToStart < 20;

    if (!isAligned && !isGracePeriod) {
        setIsWaving(false); // 逸脱時はウェーブ停止
        if (!isRerouting) {
            if (offRouteTimestamp === null) { setOffRouteTimestamp(Date.now()); } 
            else if (Date.now() - offRouteTimestamp > 7000) { handleReroute(); }
        }
        
        if (primaryHeadingDiff <= 90) { 
            setScreenColor('#C7A2D4'); setColorName('薄い紫'); setInfoText('少しルートから外れています');
        } else if (primaryHeadingDiff <= 150) {
            setScreenColor('#8A4E9E'); setColorName('紫'); setInfoText('ルートから外れています');
        } else {
            setScreenColor('#2E1537'); setColorName('黒'); setInfoText('反対方向へ進んでいます');
        }
        return;
    }

    if (offRouteTimestamp) setOffRouteTimestamp(null);
    const instructionText = currentStep.html_instructions.replace(/<[^>]*>?/gm, '');

    // --- 距離による演出分岐 ---
    
    // 10m未満: ウェーブ (中程度の速度 1000ms)
    if (isTurnUpcoming && distanceToNextStep < BLINKING_DISTANCE) {
      setIsWaving(true);
      setWaveDuration(1000); // 中程度 (1秒で1周)
      setWaveDirection(turnDirection === 'right' ? 'right' : 'left');
      
      // 色設定：右＝緑、左＝赤
      const waveCol = turnDirection === 'right' ? BASE_GREEN : BASE_RED;
      setWaveColor(waveCol);
      
      // 点滅モードはOFFにする
      if (isBlinking) setIsBlinking(false);

      if (turnDirection === 'right') {
          setScreenColor(BASE_GREEN); setColorName('緑(ウェーブ)');
      } else {
          setScreenColor(BASE_RED); setColorName('赤(ウェーブ)');
      }
      setInfoText("ここで曲がります");
      return;
    }

    // 30m未満〜10m: 単色点灯 (ウェーブなし) - 当初の仕様
    if (isTurnUpcoming && distanceToNextStep < APPROACHING_DISTANCE) {
      setIsWaving(false); // ウェーブ停止
      if (isBlinking) setIsBlinking(false);

      if (turnDirection === 'right') {
          setScreenColor(BASE_GREEN); setColorName('緑');
      } else {
          setScreenColor(BASE_RED); setColorName('赤');
      }
    } else {
      // 30m以上 または 直進: 通常モード（青）
      setIsWaving(false);
      if (isBlinking) setIsBlinking(false);
      setScreenColor(STRAIGHT_BLUE); setColorName('青'); 
    }
    setInfoText(instructionText);
  };
  
  const handleReroute = async () => {
    // リルート (変更なし)
    if (!location || !destination || isRerouting) return;
    setIsRerouting(true); setInfoText('ルートを再検索しています...');
    await getRoute(location, destination);
    setTimeout(() => { setIsRerouting(false); setOffRouteTimestamp(null); }, 5000);
  };

  const onRegionChangeComplete = (newRegion: Region) => { if (!isNavigating) { setMapRegion(newRegion); } };

  const handleStartNavigation = () => {
    // ナビ開始時のモード選択 (変更なし)
    if (route) {
        Alert.alert('案内モードを選択', 'どちらの案内方法にしますか？', [
            { text: '色で案内 (提灯モード)', onPress: () => startNavigationWithType('color') },
            { text: '地図で案内', onPress: () => startNavigationWithType('map') },
            { text: 'キャンセル', style: 'cancel' }
        ]);
    } else { Alert.alert('エラー', '目的地を選択してルートを決定してください。'); }
  };

  const startNavigationWithType = (type: 'color' | 'map') => {
    // (変更なし)
    if (type === 'color') {
        try { navigation.setOptions({ tabBarStyle: { display: 'none' } }); } catch (e) { console.warn("Could not hide tab bar:", e); }
        Alert.alert('色で案内を開始', '提灯の中に入れて、画面の色と指示を確認してください。');
    } else {
        try { navigation.setOptions({ tabBarStyle: { display: 'flex' } }); } catch (e) { console.warn("Could not show tab bar:", e); }
    }
    setNavigationMode(type); setCurrentStepIndex(0); setIsNavigating(true);
  };
  
  const stopNavigation = (endMessage?: string) => {
    // (変更なし)
    try { navigation.setOptions({ tabBarStyle: { display: 'flex' } }); } catch (e) { console.warn("Could not show tab bar:", e); }

    setIsBlinking(false); setIsWaving(false); setIsNavigating(false); setNavigationMode(null); setScreenColor('gray');
    setRoute(null); setCurrentStepIndex(0); setColorName(''); setOffRouteTimestamp(null);
    setIsRerouting(false); setInfoText(endMessage || '目的地を設定してください');
    if (endMessage) { Alert.alert('ルート案内終了', endMessage); } 
    else { Alert.alert('ルート案内終了', '地図画面に戻りました。'); }
  };

  const getBearing = (start: { latitude: number; longitude: number; }, end: { latitude: number; longitude: number; }) => {
    // 角度計算 (変更なし)
    const startLat = toRadians(start.latitude); const startLng = toRadians(start.longitude);
    const endLat = toRadians(end.latitude); const endLng = toRadians(end.longitude);
    const y = Math.sin(endLng - startLng) * Math.cos(endLat);
    const x = Math.cos(startLat) * Math.sin(endLat) - Math.sin(startLat) * Math.cos(endLat) * Math.cos(endLng - startLng);
    let bearing = toDegrees(Math.atan2(y, x));
    return (bearing + 360) % 360;
  };

  const toRadians = (deg: number) => deg * Math.PI / 180;
  const toDegrees = (rad: number) => rad * 180 / Math.PI;

  const haversine = ([lat1, lon1]: [number, number], [lat2, lon2]: [number, number]) => {
    // 距離計算 (変更なし)
    const R = 6371e3;
    const φ1 = lat1 * Math.PI / 180; const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180; const Δλ = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  const getRoute = async (start: { latitude: number, longitude: number }, end: { latitude: number, longitude: number }) => {
    // ルート取得 (変更なし)
    try {
      const response = await fetch(`https://maps.googleapis.com/maps/api/directions/json?origin=${start.latitude},${start.longitude}&destination=${end.latitude},${end.longitude}&mode=walking&language=ja&key=${GOOGLE_MAPS_API_KEY}`);
      const data = await response.json();
      if (data.routes.length > 0) {
        const polyline = data.routes[0].overview_polyline.points;
        const decodedPolyline = decodePolyline(polyline);
        const steps = data.routes[0].legs[0].steps;
        setRoute({ points: decodedPolyline, steps: steps });
        setCurrentStepIndex(0);
      } else { Alert.alert('ルートが見つかりません', '目的地までのルートが見つかりませんでした。'); setRoute(null); }
    } catch (error) { console.error(error); Alert.alert('エラー', 'ルート情報の取得中に問題が発生しました。'); setRoute(null); }
  };

  const decodePolyline = (encoded: string) => {
    // Polylineデコード (変更なし)
    let points: { latitude: number; longitude: number }[] = [];
    let index = 0, lat = 0, lng = 0;
    while (index < encoded.length) {
      let b, shift = 0, result = 0;
      do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      let dlat = ((result & 1) != 0 ? ~(result >> 1) : (result >> 1));
      lat += dlat;
      shift = 0; result = 0;
      do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      let dlng = ((result & 1) != 0 ? ~(result >> 1) : (result >> 1));
      lng += dlng;
      points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
    }
    return points;
  };

  const handleMapPress = async (event: any) => {
    // 地図タップ (変更なし)
    const { latitude, longitude } = event.nativeEvent.coordinate;
    setDestination({ latitude, longitude });
    if (location) { await getRoute(location, { latitude, longitude }); }
  };

  const handleSearch = async () => {
    // 検索処理 (変更なし)
    try {
      const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(searchQuery)}&language=ja&key=${GOOGLE_MAPS_API_KEY}`);
      const data = await response.json();
      if (data.results.length > 0) {
        const { lat, lng } = data.results[0].geometry.location;
        const newDestination = { latitude: lat, longitude: lng };
        setDestination(newDestination);
        if (location) { await getRoute(location, newDestination); }
        mapRef.current?.animateToRegion({ ...mapRegion, latitude: lat, longitude: lng }, 1000);
      } else { Alert.alert('検索結果なし', '指定された場所が見つかりませんでした。'); }
    } catch (error) { console.error(error); Alert.alert('エラー', '場所の検索中に問題が発生しました。'); }
  };
  
  const renderContent = () => {
    if (!isNavigating) {
      return (
        <>
          <MapView ref={mapRef} style={styles.map} initialRegion={mapRegion} showsUserLocation onPress={handleMapPress} onRegionChangeComplete={onRegionChangeComplete}>
            {destination && <Marker coordinate={destination} title="目的地" pinColor="red" />}
            {route && <Polyline coordinates={route.points} strokeColor="blue" strokeWidth={5} />}
          </MapView>
          <View style={styles.searchBox}>
            <TextInput style={styles.searchInput} placeholder="目的地を検索" value={searchQuery} onChangeText={setSearchQuery} onSubmitEditing={handleSearch} />
            <TouchableOpacity style={styles.searchButton} onPress={handleSearch}><Ionicons name="search" size={24} color="white" /></TouchableOpacity>
          </View>
          {destination && <TouchableOpacity style={styles.startButton} onPress={handleStartNavigation}><Text style={styles.startButtonText}>ルート案内を開始</Text></TouchableOpacity>}
        </>
      );
    }

    if (navigationMode === 'color') {
      return (
        <>
          {/* ウェーブモード時はWaveScreenを表示、それ以外は単色背景 */}
          {isWaving ? (
            <WaveScreen color={waveColor} direction={waveDirection} duration={waveDuration} />
          ) : (
            <View style={[styles.coloredScreen, { backgroundColor: screenColor }]} />
          )}
          <TouchableOpacity style={styles.closeButton} onPress={() => stopNavigation()}><Ionicons name="close-circle" size={50} color="white" /></TouchableOpacity>
        </>
      );
    }

    if (navigationMode === 'map') {
      return (
        <>
          <MapView ref={mapRef} style={styles.map} initialRegion={mapRegion} showsUserLocation showsCompass={false}>
            {destination && <Marker coordinate={destination} title="目的地" pinColor="red" />}
            {route && <Polyline coordinates={route.points} strokeColor="blue" strokeWidth={5} />}
          </MapView>
          <TouchableOpacity style={styles.closeButton} onPress={() => stopNavigation()}><Ionicons name="close-circle" size={50} color="black" /></TouchableOpacity>
        </>
      );
    }
    return null;
  };

  return (
    <View style={styles.container}>
      {renderContent()}
      <View style={styles.infoBox}>
        {isNavigating && navigationMode === 'map' && colorName && (<Text style={styles.colorNameText}>現在の色: {colorName}</Text>)}
        <Text style={styles.infoText}>{infoText}</Text>
        {errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}
      </View>
    </View>
  );
};
const styles = StyleSheet.create({
  // スタイル (変更なし)
  container: { flex: 1 },
  map: { ...StyleSheet.absoluteFillObject },
  coloredScreen: { ...StyleSheet.absoluteFillObject },
  startButton: { position: 'absolute', bottom: 100, alignSelf: 'center', backgroundColor: '#007AFF', paddingVertical: 15, paddingHorizontal: 30, borderRadius: 30, zIndex: 1, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.25, shadowRadius: 3.84, elevation: 5 },
  startButtonText: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  closeButton: { position: 'absolute', top: 60, right: 20, zIndex: 1 },
  infoBox: { position: 'absolute', bottom: 20, left: 20, right: 20, backgroundColor: 'rgba(0, 0, 0, 0.7)', padding: 15, borderRadius: 10, zIndex: 1 },
  infoText: { fontSize: 18, fontWeight: 'bold', color: 'white', textAlign: 'center' },
  errorText: { color: '#FF3B30', textAlign: 'center', marginTop: 5 },
  searchBox: { position: 'absolute', top: 60, left: 10, right: 10, flexDirection: 'row', backgroundColor: 'white', borderRadius: 10, padding: 5, zIndex: 1, shadowColor: "#000", shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.25, shadowRadius: 3.84, elevation: 5 },
  searchInput: { flex: 1, height: 40, paddingHorizontal: 10, fontSize: 16 },
  searchButton: { backgroundColor: '#007AFF', padding: 10, borderRadius: 5, justifyContent: 'center', alignItems: 'center' },
  colorNameText: { fontSize: 16, color: '#FFFFFF', textAlign: 'center', fontWeight: 'bold', marginBottom: 5 }
});

export default App;